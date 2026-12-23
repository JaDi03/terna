//! Committed Shielded Payment: a contract demands a private payment of an exact amount to an
//! exact recipient and enforces it on chain, without anyone else learning either.
//!
//! The payee publishes `c_pay = Poseidon2(amount, payee note key, blinding; domain 1)`, which is
//! the commitment of the pool note the payment has to create. The payer proves a private pool
//! transfer whose first output is that note. `settle` forwards the transfer only if it is, and
//! the pool's own proof guarantees that a note with that commitment holds that amount for that
//! key.
//!
//! This module depends only on the pool interface, so any contract can use it. The caller must
//! authorize the payer and make sure each commitment is settled once.

use soroban_sdk::{crypto::bn254::Bn254Fr, Address, Env, I256, U256};

use crate::spp;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PaymentError {
    /// The transfer would move public tokens in or out of the pool.
    TouchesPublicTokens,
    /// The transfer does not create the committed note.
    WrongNote,
}

/// True iff `c` is a field element in its only valid encoding. Without this check `c` and
/// `c + modulus` would be two names for the same note.
pub fn is_canonical(c: &U256) -> bool {
    Bn254Fr::from_u256(c.clone()).as_u256() == c
}

/// Runs the private transfer in `pool`, only if it creates exactly the note `c_pay`.
pub fn settle(
    env: &Env,
    pool: &Address,
    c_pay: &U256,
    proof: &spp::Proof,
    ext_data: &spp::ExtData,
) -> Result<(), PaymentError> {
    if ext_data.ext_amount != I256::from_i32(env, 0) {
        return Err(PaymentError::TouchesPublicTokens);
    }
    if proof.output_commitment0 != *c_pay {
        return Err(PaymentError::WrongNote);
    }
    spp::Client::new(env, pool).transact(proof, ext_data, &env.current_contract_address());
    Ok(())
}
