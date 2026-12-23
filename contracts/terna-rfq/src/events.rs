use soroban_sdk::{contractevent, BytesN, String, Vec, U256};

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SupplierAdded {
    #[topic]
    pub identity: BytesN<32>,
    pub name: String,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SupplierRemoved {
    #[topic]
    pub identity: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RfqCreated {
    #[topic]
    pub rfq_id: u64,
    pub buyer_identity: BytesN<32>,
    pub invited: Vec<BytesN<32>>,
    pub close_ts: u64,
    pub close_round: u64,
    pub bond: i128,
    pub has_ceiling: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BidSubmitted {
    #[topic]
    pub rfq_id: u64,
    #[topic]
    pub identity: BytesN<32>,
    pub c_pay: U256,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RfqClosed {
    #[topic]
    pub rfq_id: u64,
    pub round: u64,
    pub signature: BytesN<96>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RfqAwarded {
    #[topic]
    pub rfq_id: u64,
    pub winner: BytesN<32>,
    pub invalid: Vec<BytesN<32>>,
    /// Bidders left out because the operator removed them from the supplier list.
    pub delisted: Vec<BytesN<32>>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RfqVoid {
    #[topic]
    pub rfq_id: u64,
    pub invalid: Vec<BytesN<32>>,
    /// Bidders left out because the operator removed them from the supplier list.
    pub delisted: Vec<BytesN<32>>,
    /// True when nobody awarded in time and anyone closed it out.
    pub expired: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RfqCancelled {
    #[topic]
    pub rfq_id: u64,
    /// True when the buyer cancelled after the envelopes could be opened.
    pub after_close: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BondRefunded {
    #[topic]
    pub rfq_id: u64,
    #[topic]
    pub identity: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BondSlashed {
    #[topic]
    pub rfq_id: u64,
    #[topic]
    pub identity: BytesN<32>,
}

/// The auditor's verdict on an envelope the buyer marked invalid.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MarkRuled {
    #[topic]
    pub rfq_id: u64,
    #[topic]
    pub identity: BytesN<32>,
    /// False when the envelope was valid: the bond goes back to the supplier.
    pub upheld: bool,
}

/// A bond that reached the contract without a bid went back to its supplier.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StrayReturned {
    #[topic]
    pub identity: BytesN<32>,
    pub change_note: U256,
    pub amount: i128,
}

/// The winner's committed note was created in the pool: exact amount, exact recipient.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RfqPaid {
    #[topic]
    pub rfq_id: u64,
    pub c_pay: U256,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuditAnchored {
    #[topic]
    pub rfq_id: u64,
    pub seq: u32,
    pub report_hash: BytesN<32>,
    pub record_hash: BytesN<32>,
}
