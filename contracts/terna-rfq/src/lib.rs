#![no_std]
//! Terna RFQ: sealed bids opened by a drand time lock, an award proven in zero knowledge, and
//! bonds and payment moved through a Stellar Private Payments pool.
//!
//! The contract never sees a price. It checks a proof that the winner holds the lowest valid bid
//! within the ceiling (`award_proof`), and that the payment creates exactly the note the winner
//! committed to (`committed_payment`). Whether an envelope marked invalid really is, it cannot
//! check: the auditor does, off chain, with the same envelopes, and its signed ruling decides
//! whether the buyer gets that bond or the supplier takes it back.

mod award_proof;
mod bond;
mod errors;
mod events;
mod types;

#[cfg(test)]
mod test;
#[cfg(test)]
mod test_vectors;

use soroban_sdk::{
    contract, contractimpl, xdr::ToXdr, Address, Bytes, BytesN, Env, IntoVal, String, Val, Vec,
    U256,
};

pub use committed_payment::spp::{ExtData, Groth16Proof, Proof};
pub use errors::Error;
pub use types::{Audit, Bid, BondState, Config, Rfq, Sealed, Status, Supplier};

use award_proof::{Claim, Statement};
use drand_quicknet as drand;
use events::*;
use types::DataKey;

/// Bids stop at `close_ts`; the time lock opens at least this much later, so no envelope can be
/// opened while the ledger still accepts bids.
pub const LOCK_MARGIN_SECS: u64 = 30;
/// Shortest and longest time between creating an RFQ and its close.
pub const MIN_OPEN_SECS: u64 = 60;
pub const MAX_OPEN_SECS: u64 = 90 * 24 * 3600;
/// After this long without an award, anyone can void the RFQ so bonds come back.
pub const AWARD_WINDOW_SECS: u64 = 7 * 24 * 3600;
/// Time the auditor has, after the award window, to rule on the envelopes marked invalid.
pub const RULING_WINDOW_SECS: u64 = 7 * 24 * 3600;
pub const MAX_INVITED: u32 = award_proof::SLOTS;
/// Suppliers listed at the same time; removing one frees its place.
pub const MAX_SUPPLIERS: u32 = 256;
pub const MAX_ENVELOPE_BYTES: u32 = 4096;
pub const MAX_NAME_BYTES: u32 = 64;

// Rent is paid per byte and per ledger, so entries live a few weeks and are extended on use.
// An archived entry is restored, not lost.
const DAY_LEDGERS: u32 = 17_280;
const INSTANCE_BUMP: u32 = 7 * DAY_LEDGERS;
const INSTANCE_THRESHOLD: u32 = INSTANCE_BUMP - DAY_LEDGERS;
const ENTRY_BUMP: u32 = 30 * DAY_LEDGERS;
const ENTRY_THRESHOLD: u32 = ENTRY_BUMP - DAY_LEDGERS;

const BIND_DOMAIN: &[u8] = b"terna-rfq/bind/v1";
const ANCHOR_DOMAIN: &[u8] = b"terna-rfq/anchor/v1";
const RULING_DOMAIN: &[u8] = b"terna-rfq/ruling/v1";
const STRAY_DOMAIN: &[u8] = b"terna-rfq/stray/v1";

#[contract]
pub struct TernaRfq;

#[contractimpl]
impl TernaRfq {
    pub fn __constructor(env: Env, config: Config) -> Result<(), Error> {
        // The award circuit compares amounts as 64-bit integers.
        if config.min_amount <= 0
            || config.max_amount < config.min_amount
            || config.max_amount > u64::MAX as i128
        {
            return Err(Error::InvalidConfig);
        }
        env.storage().instance().set(&DataKey::Config, &config);
        env.storage().instance().set(&DataKey::NextRfq, &1u64);
        bump_instance(&env);
        Ok(())
    }

    // ----- Operator: supplier list -------------------------------------------------------

    /// Adds a supplier, or brings a removed one back. Only listed suppliers can bid or win.
    pub fn add_supplier(env: Env, identity: BytesN<32>, name: String) -> Result<(), Error> {
        let cfg = config(&env);
        cfg.admin.require_auth();
        if name.is_empty() || name.len() > MAX_NAME_BYTES {
            return Err(Error::NameTooLong);
        }
        if !is_active(&env, &identity) {
            let mut ids = supplier_ids(&env);
            if ids.len() >= MAX_SUPPLIERS {
                return Err(Error::TooManySuppliers);
            }
            ids.push_back(identity.clone());
            put(&env, &DataKey::SupplierIds, &ids);
        }
        put(
            &env,
            &DataKey::Supplier(identity.clone()),
            &Supplier {
                name: name.clone(),
                active: true,
            },
        );
        bump_instance(&env);
        SupplierAdded { identity, name }.publish(&env);
        Ok(())
    }

    /// Removes a supplier: from now on it cannot bid nor be awarded, and its place on the list
    /// is free. Its name stays readable for past RFQs, and bonds it already posted can still be
    /// reclaimed.
    pub fn remove_supplier(env: Env, identity: BytesN<32>) -> Result<(), Error> {
        let cfg = config(&env);
        cfg.admin.require_auth();
        let key = DataKey::Supplier(identity.clone());
        let mut s: Supplier = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NotListed)?;
        s.active = false;
        put(&env, &key, &s);
        let mut ids = supplier_ids(&env);
        if let Some(i) = ids.first_index_of(&identity) {
            ids.remove(i);
            put(&env, &DataKey::SupplierIds, &ids);
        }
        bump_instance(&env);
        SupplierRemoved { identity }.publish(&env);
        Ok(())
    }

    // ----- Buyer: create -----------------------------------------------------------------

    #[allow(clippy::too_many_arguments)]
    pub fn create_rfq(
        env: Env,
        buyer_acct: Address,
        buyer_identity: BytesN<32>,
        bind_sig: BytesN<64>,
        buyer_enc_pk: BytesN<32>,
        request_hash: BytesN<32>,
        invited: Vec<BytesN<32>>,
        close_ts: u64,
        bond: i128,
        ceiling: Option<Sealed>,
    ) -> Result<u64, Error> {
        buyer_acct.require_auth();
        let cfg = config(&env);
        verify_bind(&env, &buyer_identity, &buyer_acct, &bind_sig);

        let now = env.ledger().timestamp();
        if close_ts < now.saturating_add(MIN_OPEN_SECS) {
            return Err(Error::CloseTooSoon);
        }
        if close_ts > now.saturating_add(MAX_OPEN_SECS) {
            return Err(Error::CloseTooFar);
        }
        check_amount(&cfg, bond)?;
        if invited.is_empty() || invited.len() > MAX_INVITED {
            return Err(Error::InvitedCount);
        }
        for (i, id) in invited.iter().enumerate() {
            if id == buyer_identity {
                return Err(Error::BuyerInvited);
            }
            if !is_active(&env, &id) {
                return Err(Error::NotListed);
            }
            for other in invited.iter().skip(i + 1) {
                if other == id {
                    return Err(Error::DuplicateInvited);
                }
            }
        }
        if let Some(c) = &ceiling {
            check_envelope(&c.envelope)?;
            check_canonical(&c.commitment)?;
        }

        let rfq_id: u64 = env.storage().instance().get(&DataKey::NextRfq).unwrap_or(1);
        env.storage()
            .instance()
            .set(&DataKey::NextRfq, &(rfq_id + 1));
        let close_round = drand::first_round_at_or_after(close_ts + LOCK_MARGIN_SECS);
        let has_ceiling = ceiling.is_some();
        let rfq = Rfq {
            buyer_acct,
            buyer_identity: buyer_identity.clone(),
            buyer_enc_pk,
            request_hash,
            invited: invited.clone(),
            close_ts,
            close_round,
            bond,
            has_ceiling,
            status: Status::Open,
            drand_sig: None,
            winner: None,
            bid_count: 0,
        };
        put(&env, &DataKey::Rfq(rfq_id), &rfq);
        if let Some(c) = &ceiling {
            put(&env, &DataKey::Ceiling(rfq_id), c);
        }
        bump_instance(&env);
        RfqCreated {
            rfq_id,
            buyer_identity,
            invited,
            close_ts,
            close_round,
            bond,
            has_ceiling,
        }
        .publish(&env);
        Ok(rfq_id)
    }

    // ----- Supplier: bid -----------------------------------------------------------------

    /// Stores the commitment of the note that would pay this bid and its double envelope, and
    /// takes the bond from the pool in the same transaction. The withdrawal has to carry the tag
    /// of this bid (`bond_tag_note`).
    #[allow(clippy::too_many_arguments)]
    pub fn submit_bid(
        env: Env,
        rfq_id: u64,
        acct: Address,
        identity: BytesN<32>,
        bind_sig: BytesN<64>,
        c_pay: U256,
        envelope: Bytes,
        proof: Proof,
        ext_data: ExtData,
    ) -> Result<(), Error> {
        acct.require_auth();
        let cfg = config(&env);
        let mut rfq = load_rfq(&env, rfq_id)?;
        if rfq.status != Status::Open {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() >= rfq.close_ts {
            return Err(Error::BidsClosed);
        }
        if !rfq.invited.contains(&identity) {
            return Err(Error::NotInvited);
        }
        if !is_active(&env, &identity) {
            return Err(Error::NotListed);
        }
        let key = DataKey::Bid(rfq_id, identity.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::AlreadyBid);
        }
        check_envelope(&envelope)?;
        check_canonical(&c_pay)?;
        let used = DataKey::UsedCpay(c_pay.clone());
        if env.storage().persistent().has(&used) {
            return Err(Error::DuplicateCommitment);
        }
        verify_bind(&env, &identity, &acct, &bind_sig);

        put(&env, &used, &true);
        put(
            &env,
            &key,
            &Bid {
                acct: acct.clone(),
                c_pay: c_pay.clone(),
                envelope,
                bond_state: BondState::Held,
            },
        );
        rfq.bid_count += 1;
        put(&env, &DataKey::Rfq(rfq_id), &rfq);
        let tag_note = bond::tag_note(&env, rfq_id, &identity);
        bond::pull(&env, &cfg, &acct, &tag_note, &proof, &ext_data, rfq.bond)?;
        bump_instance(&env);
        BidSubmitted {
            rfq_id,
            identity,
            c_pay,
        }
        .publish(&env);
        Ok(())
    }

    // ----- Anyone: close -----------------------------------------------------------------

    /// Records the drand signature of the close round, which opens every time lock.
    pub fn close(env: Env, rfq_id: u64, signature: BytesN<96>) -> Result<(), Error> {
        let mut rfq = load_rfq(&env, rfq_id)?;
        if rfq.status != Status::Open {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() < rfq.close_ts {
            return Err(Error::TooEarly);
        }
        if !drand::verify(&env, rfq.close_round, &signature) {
            return Err(Error::BadDrandSignature);
        }
        rfq.status = Status::Closed;
        rfq.drand_sig = Some(signature.clone());
        put(&env, &DataKey::Rfq(rfq_id), &rfq);
        bump_instance(&env);
        RfqClosed {
            rfq_id,
            round: rfq.close_round,
            signature,
        }
        .publish(&env);
        Ok(())
    }

    // ----- Buyer: decide -----------------------------------------------------------------

    /// Awards to `winner`, with a proof that it holds the lowest valid bid within the ceiling.
    /// Bonds of envelopes in `invalid` wait for the auditor, who opens the same envelopes and
    /// rules on each mark (`rule_mark`).
    pub fn award(
        env: Env,
        rfq_id: u64,
        winner: BytesN<32>,
        invalid: Vec<BytesN<32>>,
        award_proof: Groth16Proof,
    ) -> Result<(), Error> {
        let cfg = config(&env);
        let mut rfq = load_rfq(&env, rfq_id)?;
        rfq.buyer_acct.require_auth();
        check_decidable(&env, &rfq)?;
        if invalid.contains(&winner) {
            return Err(Error::WinnerInvalid);
        }
        load_bid(&env, rfq_id, &winner)?;
        if !is_active(&env, &winner) {
            return Err(Error::WinnerNotListed);
        }
        mark_invalid(&env, rfq_id, &invalid)?;
        let (statement, delisted) = statement(&env, &cfg, rfq_id, &rfq);
        let slot = rfq
            .invited
            .first_index_of(&winner)
            .ok_or(Error::BidNotFound)?;
        let claim = Claim::Winner(slot);
        if !award_proof::verify(&env, &cfg.award_verifier, &statement, claim, &award_proof) {
            return Err(Error::InvalidAwardProof);
        }
        rfq.status = Status::Awarded;
        rfq.winner = Some(winner.clone());
        put(&env, &DataKey::Rfq(rfq_id), &rfq);
        bump_instance(&env);
        RfqAwarded {
            rfq_id,
            winner,
            invalid,
            delisted,
        }
        .publish(&env);
        Ok(())
    }

    /// Closes the RFQ without a winner. While any valid bid remains, it takes a proof that none
    /// fits under the ceiling; without a ceiling the buyer can only award or cancel.
    pub fn declare_void(
        env: Env,
        rfq_id: u64,
        invalid: Vec<BytesN<32>>,
        void_proof: Option<Groth16Proof>,
    ) -> Result<(), Error> {
        let cfg = config(&env);
        let mut rfq = load_rfq(&env, rfq_id)?;
        rfq.buyer_acct.require_auth();
        check_decidable(&env, &rfq)?;
        mark_invalid(&env, rfq_id, &invalid)?;
        let (statement, delisted) = statement(&env, &cfg, rfq_id, &rfq);
        if statement.valid.contains(true) {
            if !rfq.has_ceiling {
                return Err(Error::NoCeiling);
            }
            let proof = void_proof.ok_or(Error::InvalidAwardProof)?;
            let claim = Claim::NothingFits;
            if !award_proof::verify(&env, &cfg.award_verifier, &statement, claim, &proof) {
                return Err(Error::InvalidAwardProof);
            }
        }
        rfq.status = Status::Void;
        put(&env, &DataKey::Rfq(rfq_id), &rfq);
        bump_instance(&env);
        RfqVoid {
            rfq_id,
            invalid,
            delisted,
            expired: false,
        }
        .publish(&env);
        Ok(())
    }

    /// Cancels before an award. Every bond comes back. A cancel after close stays public.
    pub fn cancel(env: Env, rfq_id: u64) -> Result<(), Error> {
        let mut rfq = load_rfq(&env, rfq_id)?;
        rfq.buyer_acct.require_auth();
        if rfq.status != Status::Open && rfq.status != Status::Closed {
            return Err(Error::WrongStatus);
        }
        let after_close = env.ledger().timestamp() >= rfq.close_ts;
        rfq.status = Status::Cancelled;
        put(&env, &DataKey::Rfq(rfq_id), &rfq);
        bump_instance(&env);
        RfqCancelled {
            rfq_id,
            after_close,
        }
        .publish(&env);
        Ok(())
    }

    /// Anyone, once the award window passed without a decision: the RFQ is void and every bond
    /// comes back.
    pub fn expire(env: Env, rfq_id: u64) -> Result<(), Error> {
        let mut rfq = load_rfq(&env, rfq_id)?;
        if rfq.status != Status::Open && rfq.status != Status::Closed {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() < rfq.close_ts.saturating_add(AWARD_WINDOW_SECS) {
            return Err(Error::TooEarly);
        }
        rfq.status = Status::Void;
        put(&env, &DataKey::Rfq(rfq_id), &rfq);
        bump_instance(&env);
        RfqVoid {
            rfq_id,
            invalid: Vec::new(&env),
            delisted: Vec::new(&env),
            expired: true,
        }
        .publish(&env);
        Ok(())
    }

    // ----- Bonds -------------------------------------------------------------------------

    /// The auditor's signed verdict on an envelope the buyer marked invalid: upheld, the bond is
    /// the buyer's; otherwise it is the supplier's again. Anyone may submit it, once.
    pub fn rule_mark(
        env: Env,
        rfq_id: u64,
        identity: BytesN<32>,
        upheld: bool,
        signature: BytesN<64>,
    ) -> Result<(), Error> {
        let cfg = config(&env);
        let rfq = load_rfq(&env, rfq_id)?;
        let mut bid = load_bid(&env, rfq_id, &identity)?;
        if bid.bond_state != BondState::Invalid {
            return Err(Error::WrongBondState);
        }
        if ruling_window_over(&env, &rfq) {
            return Err(Error::RulingWindowOver);
        }
        env.crypto().ed25519_verify(
            &cfg.auditor_identity,
            &ruling_message(&env, rfq_id, &identity, upheld),
            &signature,
        );
        bid.bond_state = if upheld {
            BondState::Confirmed
        } else {
            BondState::Held
        };
        put(&env, &DataKey::Bid(rfq_id, identity.clone()), &bid);
        bump_instance(&env);
        MarkRuled {
            rfq_id,
            identity,
            upheld,
        }
        .publish(&env);
        Ok(())
    }

    /// The supplier's own account takes its bond back into its pool note. A bond marked invalid
    /// comes back too once the auditor's time to rule passed without a verdict.
    pub fn refund_bond(
        env: Env,
        rfq_id: u64,
        identity: BytesN<32>,
        proof: Proof,
        ext_data: ExtData,
    ) -> Result<(), Error> {
        let cfg = config(&env);
        let rfq = load_rfq(&env, rfq_id)?;
        if !matches!(
            rfq.status,
            Status::Awarded | Status::Paid | Status::Void | Status::Cancelled
        ) {
            return Err(Error::WrongStatus);
        }
        let mut bid = load_bid(&env, rfq_id, &identity)?;
        bid.acct.require_auth();
        let unruled = bid.bond_state == BondState::Invalid && ruling_window_over(&env, &rfq);
        if bid.bond_state != BondState::Held && !unruled {
            return Err(Error::WrongBondState);
        }
        bid.bond_state = BondState::Refunded;
        put(&env, &DataKey::Bid(rfq_id, identity.clone()), &bid);
        bond::release(&env, &cfg, &proof, &ext_data, rfq.bond)?;
        bump_instance(&env);
        BondRefunded { rfq_id, identity }.publish(&env);
        Ok(())
    }

    /// The buyer takes the bond of an invalid envelope into its own pool note, once the auditor
    /// upheld the mark.
    pub fn claim_slashed(
        env: Env,
        rfq_id: u64,
        identity: BytesN<32>,
        proof: Proof,
        ext_data: ExtData,
    ) -> Result<(), Error> {
        let cfg = config(&env);
        let rfq = load_rfq(&env, rfq_id)?;
        rfq.buyer_acct.require_auth();
        let mut bid = load_bid(&env, rfq_id, &identity)?;
        if bid.bond_state != BondState::Confirmed {
            return Err(Error::WrongBondState);
        }
        bid.bond_state = BondState::Slashed;
        put(&env, &DataKey::Bid(rfq_id, identity.clone()), &bid);
        bond::release(&env, &cfg, &proof, &ext_data, rfq.bond)?;
        bump_instance(&env);
        BondSlashed { rfq_id, identity }.publish(&env);
        Ok(())
    }

    /// Gives back a bond withdrawal that was sent straight to the pool and reached this contract
    /// without a bid. The auditor signs whose it is, from the tag that withdrawal carries;
    /// `change_note` is its first output, which tells it apart. Bonds of bids are out of reach.
    #[allow(clippy::too_many_arguments)]
    pub fn return_stray(
        env: Env,
        acct: Address,
        identity: BytesN<32>,
        bind_sig: BytesN<64>,
        change_note: U256,
        amount: i128,
        signature: BytesN<64>,
        proof: Proof,
        ext_data: ExtData,
    ) -> Result<(), Error> {
        acct.require_auth();
        let cfg = config(&env);
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let key = DataKey::Returned(change_note.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::AlreadyReturned);
        }
        if bond::surplus(&env, &cfg) < amount {
            return Err(Error::NothingToReturn);
        }
        verify_bind(&env, &identity, &acct, &bind_sig);
        env.crypto().ed25519_verify(
            &cfg.auditor_identity,
            &stray_message(&env, &identity, &change_note, amount),
            &signature,
        );
        put(&env, &key, &true);
        bond::push(&env, &cfg, &proof, &ext_data, amount)?;
        bump_instance(&env);
        StrayReturned {
            identity,
            change_note,
            amount,
        }
        .publish(&env);
        Ok(())
    }

    // ----- Payment -----------------------------------------------------------------------

    /// The buyer pays the winner inside the pool. Only a transfer that creates exactly the note
    /// the winner committed to goes through: its price, to its key, with nothing public moving.
    pub fn pay(env: Env, rfq_id: u64, proof: Proof, ext_data: ExtData) -> Result<(), Error> {
        let cfg = config(&env);
        let mut rfq = load_rfq(&env, rfq_id)?;
        rfq.buyer_acct.require_auth();
        if rfq.status != Status::Awarded {
            return Err(Error::WrongStatus);
        }
        let winner = rfq.winner.clone().ok_or(Error::WrongStatus)?;
        let c_pay = load_bid(&env, rfq_id, &winner)?.c_pay;
        rfq.status = Status::Paid;
        put(&env, &DataKey::Rfq(rfq_id), &rfq);
        committed_payment::settle(&env, &cfg.pool, &c_pay, &proof, &ext_data)?;
        bump_instance(&env);
        RfqPaid { rfq_id, c_pay }.publish(&env);
        Ok(())
    }

    // ----- Audit -------------------------------------------------------------------------

    /// Anchors the hashes of the auditor's confidential report and of the public record, signed
    /// with the auditor identity. Anyone may submit them. A later pair replaces the stored one,
    /// and an old signature cannot bring an earlier pair back.
    pub fn anchor(
        env: Env,
        rfq_id: u64,
        report_hash: BytesN<32>,
        record_hash: BytesN<32>,
        signature: BytesN<64>,
    ) -> Result<(), Error> {
        let cfg = config(&env);
        let rfq = load_rfq(&env, rfq_id)?;
        if matches!(rfq.status, Status::Open | Status::Closed) {
            return Err(Error::WrongStatus);
        }
        let audit = Audit {
            seq: next_anchor_seq(&env, rfq_id),
            report_hash,
            record_hash,
        };
        env.crypto().ed25519_verify(
            &cfg.auditor_identity,
            &anchor_message(&env, rfq_id, &audit),
            &signature,
        );
        put(&env, &DataKey::Audit(rfq_id), &audit);
        bump_instance(&env);
        AuditAnchored {
            rfq_id,
            seq: audit.seq,
            report_hash: audit.report_hash,
            record_hash: audit.record_hash,
        }
        .publish(&env);
        Ok(())
    }

    // ----- Views -------------------------------------------------------------------------

    pub fn get_config(env: Env) -> Config {
        config(&env)
    }

    pub fn get_rfq(env: Env, rfq_id: u64) -> Result<Rfq, Error> {
        load_rfq(&env, rfq_id)
    }

    /// Number of RFQs created. Their ids go from 1 to this number.
    pub fn get_rfq_count(env: Env) -> u64 {
        let next: u64 = env.storage().instance().get(&DataKey::NextRfq).unwrap_or(1);
        next - 1
    }

    /// Bids of an RFQ, in invitation order, with the identity that placed each.
    pub fn get_bids(env: Env, rfq_id: u64) -> Result<Vec<(BytesN<32>, Bid)>, Error> {
        let rfq = load_rfq(&env, rfq_id)?;
        let mut out = Vec::new(&env);
        for id in rfq.invited.iter() {
            if let Some(b) = env
                .storage()
                .persistent()
                .get::<_, Bid>(&DataKey::Bid(rfq_id, id.clone()))
            {
                out.push_back((id, b));
            }
        }
        Ok(out)
    }

    /// The buyer's sealed ceiling, if it set one.
    pub fn get_ceiling(env: Env, rfq_id: u64) -> Option<Sealed> {
        env.storage().persistent().get(&DataKey::Ceiling(rfq_id))
    }

    /// The last pair of hashes the auditor anchored.
    pub fn get_audit(env: Env, rfq_id: u64) -> Option<Audit> {
        env.storage().persistent().get(&DataKey::Audit(rfq_id))
    }

    pub fn get_supplier(env: Env, identity: BytesN<32>) -> Option<Supplier> {
        env.storage().persistent().get(&DataKey::Supplier(identity))
    }

    /// Suppliers on the list now, without the removed ones.
    pub fn get_suppliers(env: Env) -> Vec<BytesN<32>> {
        supplier_ids(&env)
    }

    /// Message an identity signs to bind a throwaway account to itself on this contract.
    pub fn bind_message(env: Env, acct: Address) -> Bytes {
        bind_message(&env, &acct)
    }

    /// Message the auditor identity signs for the next `anchor` of this RFQ.
    pub fn anchor_message(
        env: Env,
        rfq_id: u64,
        report_hash: BytesN<32>,
        record_hash: BytesN<32>,
    ) -> Bytes {
        let audit = Audit {
            seq: next_anchor_seq(&env, rfq_id),
            report_hash,
            record_hash,
        };
        anchor_message(&env, rfq_id, &audit)
    }

    /// Message the auditor identity signs to rule on a mark (`rule_mark`).
    pub fn ruling_message(env: Env, rfq_id: u64, identity: BytesN<32>, upheld: bool) -> Bytes {
        ruling_message(&env, rfq_id, &identity, upheld)
    }

    /// Message the auditor identity signs to give a stray bond back (`return_stray`).
    pub fn stray_message(env: Env, identity: BytesN<32>, change_note: U256, amount: i128) -> Bytes {
        stray_message(&env, &identity, &change_note, amount)
    }

    /// Commitment the second output of a bid's bond withdrawal must have.
    pub fn bond_tag_note(env: Env, rfq_id: u64, identity: BytesN<32>) -> U256 {
        bond::tag_note(&env, rfq_id, &identity)
    }
}

// ----- Helpers ---------------------------------------------------------------------------

fn config(env: &Env) -> Config {
    env.storage()
        .instance()
        .get(&DataKey::Config)
        .expect("constructed")
}

fn load_rfq(env: &Env, rfq_id: u64) -> Result<Rfq, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Rfq(rfq_id))
        .ok_or(Error::RfqNotFound)
}

fn load_bid(env: &Env, rfq_id: u64, identity: &BytesN<32>) -> Result<Bid, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Bid(rfq_id, identity.clone()))
        .ok_or(Error::BidNotFound)
}

fn supplier_ids(env: &Env) -> Vec<BytesN<32>> {
    env.storage()
        .persistent()
        .get(&DataKey::SupplierIds)
        .unwrap_or(Vec::new(env))
}

fn is_active(env: &Env, identity: &BytesN<32>) -> bool {
    env.storage()
        .persistent()
        .get::<_, Supplier>(&DataKey::Supplier(identity.clone()))
        .map(|s| s.active)
        .unwrap_or(false)
}

fn check_canonical(commitment: &U256) -> Result<(), Error> {
    if !committed_payment::is_canonical(commitment) {
        return Err(Error::NonCanonicalCommitment);
    }
    Ok(())
}

fn check_amount(cfg: &Config, amount: i128) -> Result<(), Error> {
    if amount < cfg.min_amount || amount > cfg.max_amount {
        return Err(Error::InvalidAmount);
    }
    Ok(())
}

fn check_envelope(envelope: &Bytes) -> Result<(), Error> {
    if envelope.is_empty() || envelope.len() > MAX_ENVELOPE_BYTES {
        return Err(Error::EnvelopeSize);
    }
    Ok(())
}

fn check_decidable(env: &Env, rfq: &Rfq) -> Result<(), Error> {
    if rfq.status != Status::Closed {
        return Err(Error::WrongStatus);
    }
    if env.ledger().timestamp() >= rfq.close_ts.saturating_add(AWARD_WINDOW_SECS) {
        return Err(Error::AwardWindowOver);
    }
    Ok(())
}

fn ruling_window_over(env: &Env, rfq: &Rfq) -> bool {
    let end = rfq
        .close_ts
        .saturating_add(AWARD_WINDOW_SECS + RULING_WINDOW_SECS);
    env.ledger().timestamp() >= end
}

fn mark_invalid(env: &Env, rfq_id: u64, invalid: &Vec<BytesN<32>>) -> Result<(), Error> {
    for (i, id) in invalid.iter().enumerate() {
        for other in invalid.iter().skip(i + 1) {
            if other == id {
                return Err(Error::DuplicateInvalid);
            }
        }
        let mut bid = load_bid(env, rfq_id, &id)?;
        bid.bond_state = BondState::Invalid;
        put(env, &DataKey::Bid(rfq_id, id), &bid);
    }
    Ok(())
}

/// What an award or void proof has to be about, and the bidders left out because they are no
/// longer on the supplier list.
fn statement(env: &Env, cfg: &Config, rfq_id: u64, rfq: &Rfq) -> (Statement, Vec<BytesN<32>>) {
    let mut c_pays = Vec::new(env);
    let mut valid = Vec::new(env);
    let mut delisted = Vec::new(env);
    for slot in 0..award_proof::SLOTS {
        let bid = rfq.invited.get(slot).and_then(|id| {
            let bid: Option<Bid> = env
                .storage()
                .persistent()
                .get(&DataKey::Bid(rfq_id, id.clone()));
            bid.map(|b| (id, b))
        });
        let Some((id, bid)) = bid else {
            c_pays.push_back(U256::from_u32(env, 0));
            valid.push_back(false);
            continue;
        };
        c_pays.push_back(bid.c_pay);
        let active = is_active(env, &id);
        valid.push_back(active && bid.bond_state != BondState::Invalid);
        if !active {
            delisted.push_back(id);
        }
    }
    let ceiling: Option<Sealed> = env.storage().persistent().get(&DataKey::Ceiling(rfq_id));
    let statement = Statement {
        c_pays,
        valid,
        ceiling: ceiling.map(|c| c.commitment),
        min_amount: cfg.min_amount,
        max_amount: cfg.max_amount,
    };
    (statement, delisted)
}

fn next_anchor_seq(env: &Env, rfq_id: u64) -> u32 {
    let last: Option<Audit> = env.storage().persistent().get(&DataKey::Audit(rfq_id));
    last.map(|a| a.seq).unwrap_or(0) + 1
}

fn anchor_message(env: &Env, rfq_id: u64, audit: &Audit) -> Bytes {
    let mut msg = Bytes::from_slice(env, ANCHOR_DOMAIN);
    msg.append(&env.current_contract_address().to_xdr(env));
    msg.extend_from_array(&rfq_id.to_be_bytes());
    msg.extend_from_array(&audit.seq.to_be_bytes());
    msg.append(&audit.report_hash.clone().into());
    msg.append(&audit.record_hash.clone().into());
    msg
}

fn ruling_message(env: &Env, rfq_id: u64, identity: &BytesN<32>, upheld: bool) -> Bytes {
    let mut msg = Bytes::from_slice(env, RULING_DOMAIN);
    msg.append(&env.current_contract_address().to_xdr(env));
    msg.extend_from_array(&rfq_id.to_be_bytes());
    msg.append(&identity.clone().into());
    msg.push_back(u8::from(upheld));
    msg
}

fn stray_message(env: &Env, identity: &BytesN<32>, change_note: &U256, amount: i128) -> Bytes {
    let mut msg = Bytes::from_slice(env, STRAY_DOMAIN);
    msg.append(&env.current_contract_address().to_xdr(env));
    msg.append(&identity.clone().into());
    msg.append(&change_note.to_be_bytes());
    msg.extend_from_array(&amount.to_be_bytes());
    msg
}

fn bind_message(env: &Env, acct: &Address) -> Bytes {
    let mut msg = Bytes::from_slice(env, BIND_DOMAIN);
    msg.append(&env.current_contract_address().to_xdr(env));
    msg.append(&acct.clone().to_xdr(env));
    msg
}

/// Fails the transaction unless `identity` signed the binding of `acct` to it.
fn verify_bind(env: &Env, identity: &BytesN<32>, acct: &Address, sig: &BytesN<64>) {
    env.crypto()
        .ed25519_verify(identity, &bind_message(env, acct), sig);
}

fn put<V: IntoVal<Env, Val>>(env: &Env, key: &DataKey, value: &V) {
    let st = env.storage().persistent();
    st.set(key, value);
    st.extend_ttl(key, ENTRY_THRESHOLD, ENTRY_BUMP);
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
}
