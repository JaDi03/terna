//! ZK Award Proof: checks, without seeing a price, that the winner holds the lowest valid bid
//! within the ceiling, or that no valid bid fits under it. Circuit: `circuits/terna-award`.

use committed_payment::spp::Groth16Proof;
use soroban_sdk::{contractclient, Address, Env, Vec, U256};

/// Bid slots of the circuit. A slot is the bidder's position in the RFQ's invitation list.
pub const SLOTS: u32 = 10;

/// Groth16 verifier with the award circuit's key built in.
#[allow(dead_code)]
#[contractclient(name = "VerifierClient")]
pub trait Verifier {
    fn verify(env: Env, proof: Groth16Proof, public_inputs: Vec<U256>) -> bool;
}

pub enum Claim {
    /// The bid in this slot wins.
    Winner(u32),
    /// No valid bid fits under the ceiling.
    NothingFits,
}

/// What the proof is about, read from contract storage and never from the caller.
pub struct Statement {
    /// Note commitment of each slot; zero where nobody bid.
    pub c_pays: Vec<U256>,
    /// Whether each slot holds a bid that counts.
    pub valid: Vec<bool>,
    pub ceiling: Option<U256>,
    pub min_amount: i128,
    pub max_amount: i128,
}

/// True iff `proof` proves `claim` about `st`.
pub fn verify(
    env: &Env,
    verifier: &Address,
    st: &Statement,
    claim: Claim,
    proof: &Groth16Proof,
) -> bool {
    let n = |v: u32| U256::from_u32(env, v);
    // Order of the public signals in award.circom.
    let mut inputs = st.c_pays.clone();
    for v in st.valid.iter() {
        inputs.push_back(n(v as u32));
    }
    let (winner, mode) = match claim {
        Claim::Winner(slot) => (slot, 0),
        Claim::NothingFits => (0, 1),
    };
    inputs.push_back(n(st.ceiling.is_some() as u32));
    inputs.push_back(st.ceiling.clone().unwrap_or(n(0)));
    inputs.push_back(n(winner));
    inputs.push_back(U256::from_u128(env, st.min_amount as u128));
    inputs.push_back(U256::from_u128(env, st.max_amount as u128));
    inputs.push_back(n(mode));
    matches!(
        VerifierClient::new(env, verifier).try_verify(proof, &inputs),
        Ok(Ok(true))
    )
}
