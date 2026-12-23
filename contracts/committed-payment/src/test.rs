//! The simulated pool records what reaches it and does not check proofs.
extern crate std;

use soroban_sdk::{
    contract, contractimpl, contracttype, crypto::bn254::Bn254Fr, testutils::Address as _, Address,
    Bytes, BytesN, Env, Vec, I256, U256,
};

use crate::{
    is_canonical, settle,
    spp::{ExtData, Groth16Proof, Proof},
    PaymentError,
};

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Transfer {
    sender: Address,
    note: U256,
}

#[contract]
struct MockPool;

#[contractimpl]
impl MockPool {
    pub fn transact(env: Env, proof: Proof, _ext_data: ExtData, sender: Address) {
        sender.require_auth();
        let transfer = Transfer {
            sender,
            note: proof.output_commitment0,
        };
        env.storage().instance().set(&0u32, &transfer);
    }

    pub fn last(env: Env) -> Option<Transfer> {
        env.storage().instance().get(&0u32)
    }
}

/// A contract of someone else that uses the crate.
#[contract]
struct Payer;

#[contractimpl]
impl Payer {
    /// 0 if it was paid, 1 if public tokens would move, 2 if the note is another one.
    pub fn pay(env: Env, pool: Address, c_pay: U256, proof: Proof, ext_data: ExtData) -> u32 {
        match settle(&env, &pool, &c_pay, &proof, &ext_data) {
            Ok(()) => 0,
            Err(PaymentError::TouchesPublicTokens) => 1,
            Err(PaymentError::WrongNote) => 2,
        }
    }
}

struct T {
    env: Env,
    pool: MockPoolClient<'static>,
    payer: PayerClient<'static>,
}

impl T {
    // No mocked authorization: the pool has to accept the calling contract as the sender.
    fn new() -> T {
        let env = Env::default();
        T {
            pool: MockPoolClient::new(&env, &env.register(MockPool, ())),
            payer: PayerClient::new(&env, &env.register(Payer, ())),
            env,
        }
    }

    fn n(&self, v: u32) -> U256 {
        U256::from_u32(&self.env, v)
    }

    fn pay(&self, c_pay: &U256, outputs: [&U256; 2], ext_amount: i32) -> u32 {
        let env = &self.env;
        let proof = Proof {
            proof: Groth16Proof {
                a: BytesN::from_array(env, &[0; 64]),
                b: BytesN::from_array(env, &[0; 128]),
                c: BytesN::from_array(env, &[0; 64]),
            },
            root: self.n(0),
            input_nullifiers: Vec::new(env),
            output_commitment0: outputs[0].clone(),
            output_commitment1: outputs[1].clone(),
            public_amount: self.n(0),
            ext_data_hash: BytesN::from_array(env, &[0; 32]),
            asp_membership_root: self.n(0),
            asp_non_membership_root: self.n(0),
            output_gvk_ciphertexts: Vec::new(env),
            input_gvk_ciphertexts: Vec::new(env),
        };
        let ext_data = ExtData {
            recipient: Address::generate(env),
            ext_amount: I256::from_i32(env, ext_amount),
            encrypted_output0: Bytes::new(env),
            encrypted_output1: Bytes::new(env),
        };
        self.payer.pay(&self.pool.address, c_pay, &proof, &ext_data)
    }
}

#[test]
fn exact_note_reaches_the_pool_sent_by_the_calling_contract() {
    let t = T::new();
    let c_pay = t.n(7);
    assert_eq!(t.pay(&c_pay, [&c_pay, &t.n(9)], 0), 0);
    let sender = t.payer.address.clone();
    assert_eq!(
        t.pool.last(),
        Some(Transfer {
            sender,
            note: c_pay
        })
    );
}

#[test]
fn another_note_never_reaches_the_pool() {
    let t = T::new();
    let c_pay = t.n(7);
    assert_eq!(t.pay(&c_pay, [&t.n(8), &t.n(9)], 0), 2);
    // The committed note as the second output, where the change goes
    assert_eq!(t.pay(&c_pay, [&t.n(8), &c_pay], 0), 2);
    assert_eq!(t.pool.last(), None);
}

#[test]
fn transfer_that_moves_public_tokens_never_reaches_the_pool() {
    let t = T::new();
    let c_pay = t.n(7);
    for amount in [1, -1] {
        assert_eq!(t.pay(&c_pay, [&c_pay, &t.n(9)], amount), 1);
    }
    assert_eq!(t.pool.last(), None);
}

#[test]
fn only_field_elements_are_canonical() {
    let t = T::new();
    let n = |v| Bn254Fr::from_u256(t.n(v));
    let largest = (n(0) - n(1)).to_u256();
    let modulus = largest.add(&t.n(1));
    for c in [t.n(0), t.n(7), largest] {
        assert!(is_canonical(&c));
    }
    let max = U256::from_be_bytes(&t.env, &Bytes::from_array(&t.env, &[0xff; 32]));
    for c in [modulus.clone(), modulus.add(&t.n(7)), max] {
        assert!(!is_canonical(&c));
    }
}
