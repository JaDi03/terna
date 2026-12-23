//! Bonds in and out of the Stellar Private Payments pool.
//!
//! The pool ties a withdrawal proof to its recipient and amount, not to who sends it. So the
//! second output of a bond withdrawal, a note of zero, has to carry the tag of its bid: a proof
//! made for one bid cannot fund another.

use committed_payment::spp::{self, ExtData, Proof};
use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    crypto::bn254::Bn254Fr,
    symbol_short, token, vec,
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, IntoVal, Symbol, Vec, U256,
};

use soroban_poseidon::{Poseidon2Config, Poseidon2Sponge};

use crate::{
    errors::Error,
    types::{Config, DataKey},
};

const TAG_DOMAIN: &[u8] = b"terna-rfq/bond/v1";
/// Domain the pool's circuit hashes note commitments with.
const NOTE_DOMAIN: u32 = 1;
const SBOX_DEGREE: u32 = 5;

type Width4 = Poseidon2Sponge<4, Bn254Fr>;

/// Commitment of the zero note that ties a bond withdrawal to one bid of this contract:
/// `Poseidon2(0, 0, tag; domain 1)`.
pub fn tag_note(env: &Env, rfq_id: u64, identity: &BytesN<32>) -> U256 {
    let mut msg = Bytes::from_slice(env, TAG_DOMAIN);
    msg.append(&env.current_contract_address().to_xdr(env));
    msg.extend_from_array(&rfq_id.to_be_bytes());
    msg.append(&identity.clone().into());
    let mut tag = env.crypto().sha256(&msg).to_array();
    // Below 2^248 it is always a field element
    tag[0] = 0;
    let zero = U256::from_u32(env, 0);
    let state = vec![
        env,
        zero.clone(),
        zero,
        U256::from_be_bytes(env, &Bytes::from_array(env, &tag)),
        U256::from_u32(env, NOTE_DOMAIN),
    ];
    env.crypto_hazmat()
        .poseidon2_permutation(
            &state,
            symbol_short!("BN254"),
            state.len(),
            SBOX_DEGREE,
            <Width4 as Poseidon2Config<4, Bn254Fr>>::ROUNDS_F,
            <Width4 as Poseidon2Config<4, Bn254Fr>>::ROUNDS_P,
            &<Width4 as Poseidon2Config<4, Bn254Fr>>::get_m_diag(env),
            &<Width4 as Poseidon2Config<4, Bn254Fr>>::get_rc(env),
        )
        .get_unchecked(0)
}

fn held_total(env: &Env) -> i128 {
    env.storage()
        .instance()
        .get(&DataKey::HeldTotal)
        .unwrap_or(0)
}

fn set_held_total(env: &Env, total: i128) {
    env.storage().instance().set(&DataKey::HeldTotal, &total);
}

/// Tokens the contract holds beyond the bonds of its bids.
pub fn surplus(env: &Env, cfg: &Config) -> i128 {
    token::Client::new(env, &cfg.token).balance(&env.current_contract_address()) - held_total(env)
}

/// Withdraws `amount` from the pool into this contract as the bond of the bid `tag_note` names,
/// spending notes of `sender`'s owner. The caller must already have required `sender`'s auth.
pub fn pull(
    env: &Env,
    cfg: &Config,
    sender: &Address,
    tag_note: &U256,
    proof: &Proof,
    ext_data: &ExtData,
    amount: i128,
) -> Result<(), Error> {
    let me = env.current_contract_address();
    if ext_data.recipient != me {
        return Err(Error::WrongRecipient);
    }
    if proof.output_commitment1 != *tag_note {
        return Err(Error::WrongBondTag);
    }
    let ext = ext_data.ext_amount.to_i128().ok_or(Error::AmountMismatch)?;
    if ext.checked_neg() != Some(amount) {
        return Err(Error::AmountMismatch);
    }
    let tk = token::Client::new(env, &cfg.token);
    let before = tk.balance(&me);
    spp::Client::new(env, &cfg.pool).transact(proof, ext_data, sender);
    if tk.balance(&me) - before != amount {
        return Err(Error::AmountMismatch);
    }
    set_held_total(env, held_total(env) + amount);
    Ok(())
}

/// Moves the bond of a bid out, to the note the proof was built for. The caller must already have
/// required the auth of whoever is owed the money.
pub fn release(
    env: &Env,
    cfg: &Config,
    proof: &Proof,
    ext_data: &ExtData,
    amount: i128,
) -> Result<(), Error> {
    set_held_total(env, held_total(env) - amount);
    push(env, cfg, proof, ext_data, amount)
}

/// Deposits `amount` held by this contract into the pool, to the note the proof was built for.
/// The caller must already have required the auth of whoever is owed the money.
pub fn push(
    env: &Env,
    cfg: &Config,
    proof: &Proof,
    ext_data: &ExtData,
    amount: i128,
) -> Result<(), Error> {
    let me = env.current_contract_address();
    let ext = ext_data.ext_amount.to_i128().ok_or(Error::AmountMismatch)?;
    if ext != amount {
        return Err(Error::AmountMismatch);
    }
    let tk = token::Client::new(env, &cfg.token);
    let before = tk.balance(&me);
    // Covers the next contract call only, so it stays right before the pool's
    env.authorize_as_current_contract(vec![
        env,
        InvokerContractAuthEntry::Contract(SubContractInvocation {
            context: ContractContext {
                contract: cfg.token.clone(),
                fn_name: Symbol::new(env, "transfer"),
                args: (me.clone(), cfg.pool.clone(), amount).into_val(env),
            },
            sub_invocations: Vec::new(env),
        }),
    ]);
    spp::Client::new(env, &cfg.pool).transact(proof, ext_data, &me);
    if before - tk.balance(&me) != amount {
        return Err(Error::AmountMismatch);
    }
    Ok(())
}
