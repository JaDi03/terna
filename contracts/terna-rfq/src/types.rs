use soroban_sdk::{contracttype, Address, Bytes, BytesN, String, Vec, U256};

/// Deployment settings, fixed at construction.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    /// Operator: on this contract it manages the supplier list and nothing else.
    pub admin: Address,
    /// Stellar Private Payments pool that holds every bond and payment.
    pub pool: Address,
    /// Token of the pool (USDC SAC).
    pub token: Address,
    /// Groth16 verifier of the award circuit.
    pub award_verifier: Address,
    /// Ed25519 key the auditor signs anchors, rulings and stray bond returns with.
    pub auditor_identity: BytesN<32>,
    /// Public key the apps encrypt the inner envelope layer to; stored for them to read.
    pub auditor_enc_pk: BytesN<32>,
    /// Smallest amount the pool accepts in one transaction.
    pub min_amount: i128,
    /// Largest amount the pool accepts in one transaction; no bond or payment may exceed it.
    pub max_amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Supplier {
    pub name: String,
    pub active: bool,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    Open,
    Closed,
    Awarded,
    /// The winner's committed note was created in the pool.
    Paid,
    Void,
    Cancelled,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BondState {
    Held,
    Refunded,
    /// Marked invalid by the buyer; the bond waits for the auditor's ruling.
    Invalid,
    /// The auditor upheld the mark; the bond goes to the buyer.
    Confirmed,
    Slashed,
}

/// A sealed ceiling: `Poseidon2(ceiling, salt; domain 0x54)` and its double envelope (drand time
/// lock outside, encrypted to buyer and auditor inside).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Sealed {
    pub commitment: U256,
    pub envelope: Bytes,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Rfq {
    pub buyer_acct: Address,
    pub buyer_identity: BytesN<32>,
    /// Public key the apps encrypt the inner envelope layer to, next to the auditor's.
    pub buyer_enc_pk: BytesN<32>,
    /// Hash of the request document (what, quantities, specs, delivery).
    pub request_hash: BytesN<32>,
    pub invited: Vec<BytesN<32>>,
    pub close_ts: u64,
    /// drand quicknet round whose signature opens the time locks.
    pub close_round: u64,
    pub bond: i128,
    /// The sealed ceiling, if any, lives under `DataKey::Ceiling`.
    pub has_ceiling: bool,
    pub status: Status,
    pub drand_sig: Option<BytesN<96>>,
    pub winner: Option<BytesN<32>>,
    pub bid_count: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Bid {
    /// Throwaway account of the supplier for this RFQ; the only one that can reclaim the bond.
    pub acct: Address,
    /// Commitment of the pool note that pays this bid if it wins:
    /// `Poseidon2(price, supplier note key, blinding; domain 1)`.
    pub c_pay: U256,
    /// Double envelope with the opening of `c_pay`.
    pub envelope: Bytes,
    pub bond_state: BondState,
}

/// What the auditor anchored last. Every earlier anchor stays in the events.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Audit {
    /// Number of anchors so far; the next signature must cover `seq + 1`.
    pub seq: u32,
    /// Hash of the confidential report, with prices and amounts.
    pub report_hash: BytesN<32>,
    /// Hash of the public record, without them.
    pub record_hash: BytesN<32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Config,
    NextRfq,
    SupplierIds,
    Supplier(BytesN<32>),
    Rfq(u64),
    Ceiling(u64),
    Bid(u64, BytesN<32>),
    /// Marks a note commitment as already offered, in any RFQ.
    UsedCpay(U256),
    Audit(u64),
    /// Sum of the bonds the contract holds for bids.
    HeldTotal,
    /// Marks a stray bond as returned, by the change note of its withdrawal.
    Returned(U256),
}
