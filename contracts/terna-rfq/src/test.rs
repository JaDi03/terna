//! Tests with a simulated pool: it moves the token like the real pool's `transact` but does not
//! check proofs. The drand signature is a real quicknet beacon. Award proofs are real, checked by
//! the real verifier contract, in the tests built with `T::with_real_verifier`; the others use a
//! stand-in that answers what it is told.
extern crate std;

use ed25519_dalek::{Signer, SigningKey};
use rand_core::OsRng;
use soroban_sdk::{
    contract, contractimpl, contracttype,
    testutils::{Address as _, Events as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Bytes, BytesN, Env, Event as _, String, Vec, I256, U256,
};

use crate::test_vectors::{self as vectors, ProofBytes};
use crate::*;

mod award_verifier_wasm {
    pub const WASM: &[u8] = include_bytes!("../vendor/award_verifier.wasm");
}

// ----- Simulated pool --------------------------------------------------------------------

#[contracttype]
enum MockKey {
    Token,
    Short,
}

#[contract]
pub struct MockPool;

#[contractimpl]
impl MockPool {
    pub fn __constructor(env: Env, token: Address) {
        env.storage().instance().set(&MockKey::Token, &token);
    }

    /// Makes withdrawals pay one unit less than requested.
    pub fn set_short(env: Env, short: bool) {
        env.storage().instance().set(&MockKey::Short, &short);
    }

    pub fn transact(env: Env, _proof: Proof, ext_data: ExtData, sender: Address) {
        sender.require_auth();
        let token: Address = env.storage().instance().get(&MockKey::Token).unwrap();
        let short: bool = env
            .storage()
            .instance()
            .get(&MockKey::Short)
            .unwrap_or(false);
        let tk = TokenClient::new(&env, &token);
        let me = env.current_contract_address();
        let amount = ext_data.ext_amount.to_i128().unwrap();
        if amount < 0 {
            let pay = -amount - if short { 1 } else { 0 };
            tk.transfer(&me, &ext_data.recipient, &pay);
        } else if amount > 0 {
            tk.transfer(&sender, &me, &amount);
        }
    }
}

#[contract]
pub struct MockVerifier;

#[contractimpl]
impl MockVerifier {
    pub fn __constructor(env: Env, answer: bool) {
        env.storage().instance().set(&0u32, &answer);
    }

    pub fn verify(env: Env, _proof: Groth16Proof, _public_inputs: Vec<U256>) -> bool {
        env.storage().instance().get(&0u32).unwrap()
    }
}

// ----- Fixtures --------------------------------------------------------------------------

const MIN: i128 = 10_000_000; // 1 USDC, 7 decimals
const MAX: i128 = 100_000_000_000; // 10,000 USDC
const BOND: i128 = 50 * MIN;

/// Real quicknet beacon, round 35011678 (api.drand.sh).
const REAL_ROUND: u64 = 35_011_678;
const REAL_SIG: [u8; 96] = [
    0x11, 0x4a, 0x4e, 0x54, 0xbb, 0xb6, 0x57, 0x82, 0x89, 0xc1, 0x3f, 0x95, 0xe6, 0x45, 0xe1, 0x4b,
    0xc0, 0x92, 0xa7, 0xb6, 0x2c, 0xcd, 0xd6, 0xc6, 0xab, 0x50, 0x23, 0x88, 0x76, 0xf6, 0x31, 0xa5,
    0x64, 0x1c, 0x6c, 0x14, 0x53, 0xa4, 0xd2, 0x34, 0x53, 0x26, 0x02, 0xd7, 0x07, 0x78, 0x98, 0x00,
    0x0c, 0x0b, 0x95, 0x5d, 0x10, 0xf2, 0xfe, 0x5e, 0xd0, 0xc6, 0x31, 0x77, 0xc3, 0xdc, 0x13, 0x48,
    0x8a, 0x34, 0xc4, 0xf8, 0xcf, 0x7a, 0xb5, 0xca, 0xee, 0x8f, 0x01, 0xb4, 0xaa, 0xbb, 0xeb, 0x5e,
    0x6b, 0x52, 0xab, 0x0f, 0x8c, 0x6b, 0x89, 0x0f, 0x0e, 0xd5, 0x0a, 0x5f, 0x08, 0xc0, 0x31, 0x39,
];

/// Close time whose time lock round is REAL_ROUND.
fn real_close_ts() -> u64 {
    drand::round_time(REAL_ROUND) - LOCK_MARGIN_SECS
}

struct Party {
    acct: Address,
    key: SigningKey,
}

impl Party {
    fn new(env: &Env) -> Self {
        Party {
            acct: Address::generate(env),
            key: SigningKey::generate(&mut OsRng),
        }
    }
    fn id(&self, env: &Env) -> BytesN<32> {
        BytesN::from_array(env, &self.key.verifying_key().to_bytes())
    }
}

fn sign(env: &Env, key: &SigningKey, msg: &Bytes) -> BytesN<64> {
    let mut buf = std::vec![0u8; msg.len() as usize];
    msg.copy_into_slice(&mut buf);
    BytesN::from_array(env, &key.sign(&buf).to_bytes())
}

fn u256(env: &Env, be: &[u8; 32]) -> U256 {
    U256::from_be_bytes(env, &Bytes::from_array(env, be))
}

fn award_proof(env: &Env, p: &ProofBytes) -> Groth16Proof {
    Groth16Proof {
        a: BytesN::from_array(env, &p.a),
        b: BytesN::from_array(env, &p.b),
        c: BytesN::from_array(env, &p.c),
    }
}

/// Only the stand-in verifier takes it.
fn any_award_proof(env: &Env) -> Groth16Proof {
    Groth16Proof {
        a: BytesN::from_array(env, &[0u8; 64]),
        b: BytesN::from_array(env, &[0u8; 128]),
        c: BytesN::from_array(env, &[0u8; 64]),
    }
}

/// A pool transfer whose first output note is `note`.
fn payment_proof(env: &Env, note: &U256) -> Proof {
    Proof {
        output_commitment0: note.clone(),
        ..dummy_proof(env)
    }
}

fn dummy_proof(env: &Env) -> Proof {
    let z = U256::from_u32(env, 0);
    Proof {
        proof: any_award_proof(env),
        root: z.clone(),
        input_nullifiers: Vec::new(env),
        output_commitment0: z.clone(),
        output_commitment1: z.clone(),
        public_amount: z.clone(),
        ext_data_hash: BytesN::from_array(env, &[0u8; 32]),
        asp_membership_root: z.clone(),
        asp_non_membership_root: z,
        output_gvk_ciphertexts: Vec::new(env),
        input_gvk_ciphertexts: Vec::new(env),
    }
}

fn ext(env: &Env, recipient: &Address, amount: i128) -> ExtData {
    ExtData {
        recipient: recipient.clone(),
        ext_amount: I256::from_i128(env, amount),
        encrypted_output0: Bytes::new(env),
        encrypted_output1: Bytes::new(env),
    }
}

struct T {
    env: Env,
    c: TernaRfqClient<'static>,
    id: Address,
    token: TokenClient<'static>,
    pool: MockPoolClient<'static>,
    admin: Address,
    auditor: SigningKey,
    buyer: Party,
    s: std::vec::Vec<Party>,
}

impl T {
    fn new() -> T {
        Self::build(|env| env.register(MockVerifier, (true,)))
    }

    fn with_failing_verifier() -> T {
        Self::build(|env| env.register(MockVerifier, (false,)))
    }

    fn with_real_verifier() -> T {
        Self::build(|env| env.register(award_verifier_wasm::WASM, ()))
    }

    fn build(verifier: impl Fn(&Env) -> Address) -> T {
        let env = Env::default();
        // Not the variant that allows non-root auth: it hides a missing authorization of the
        // contract's own token transfer to the pool (bond::push).
        env.mock_all_auths();
        env.cost_estimate().budget().reset_unlimited();
        env.ledger().set_timestamp(real_close_ts() - 3600);

        let issuer = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(issuer);
        let token = TokenClient::new(&env, &sac.address());
        let pool_id = env.register(MockPool, (sac.address(),));
        let pool = MockPoolClient::new(&env, &pool_id);
        // Funds standing in for everyone's private notes.
        StellarAssetClient::new(&env, &sac.address()).mint(&pool_id, &(1_000 * MAX));

        let admin = Address::generate(&env);
        let auditor = SigningKey::generate(&mut OsRng);
        let cfg = Config {
            admin: admin.clone(),
            pool: pool_id,
            token: sac.address(),
            award_verifier: verifier(&env),
            auditor_identity: BytesN::from_array(&env, &auditor.verifying_key().to_bytes()),
            auditor_enc_pk: BytesN::from_array(&env, &[0u8; 32]),
            min_amount: MIN,
            max_amount: MAX,
        };
        let id = env.register(TernaRfq, (cfg,));
        let c = TernaRfqClient::new(&env, &id);
        let buyer = Party::new(&env);
        let s: std::vec::Vec<Party> = (0..3).map(|_| Party::new(&env)).collect();
        for (i, p) in s.iter().enumerate() {
            c.add_supplier(
                &p.id(&env),
                &String::from_str(&env, ["Acme", "Borealis", "Cobalt"][i]),
            );
        }
        T {
            env,
            c,
            id,
            token,
            pool,
            admin,
            auditor,
            buyer,
            s,
        }
    }

    fn bind(&self, p: &Party) -> BytesN<64> {
        sign(&self.env, &p.key, &self.c.bind_message(&p.acct))
    }

    fn invited(&self) -> Vec<BytesN<32>> {
        let mut v = Vec::new(&self.env);
        for p in &self.s {
            v.push_back(p.id(&self.env));
        }
        v
    }

    fn try_create(
        &self,
        invited: &Vec<BytesN<32>>,
        close_ts: u64,
        bond: i128,
        ceiling: Option<Sealed>,
    ) -> Result<u64, Error> {
        self.c
            .try_create_rfq(
                &self.buyer.acct,
                &self.buyer.id(&self.env),
                &self.bind(&self.buyer),
                &BytesN::from_array(&self.env, &[8u8; 32]),
                &BytesN::from_array(&self.env, &[9u8; 32]),
                invited,
                &close_ts,
                &bond,
                &ceiling,
            )
            .map(|id| id.unwrap())
            .map_err(|e| e.unwrap())
    }

    fn create(&self, ceiling: Option<Sealed>) -> u64 {
        self.try_create(&self.invited(), real_close_ts(), BOND, ceiling)
            .unwrap()
    }

    fn ceiling(&self, commitment: &[u8; 32]) -> Option<Sealed> {
        Some(Sealed {
            commitment: u256(&self.env, commitment),
            envelope: self.envelope(),
        })
    }

    fn envelope(&self) -> Bytes {
        Bytes::from_array(&self.env, &[1u8; 300])
    }

    /// A commitment nobody used before.
    fn fresh_c_pay(&self) -> U256 {
        let mut b = SigningKey::generate(&mut OsRng).to_bytes();
        b[0] = 0;
        u256(&self.env, &b)
    }

    /// The bond withdrawal supplier `i` proves for its bid in `rfq`.
    fn bond_proof(&self, rfq: u64, i: usize) -> Proof {
        Proof {
            output_commitment1: self.c.bond_tag_note(&rfq, &self.sid(i)),
            ..dummy_proof(&self.env)
        }
    }

    fn bid_with(&self, rfq: u64, i: usize, c_pay: &U256) -> Result<(), Error> {
        let p = &self.s[i];
        self.c
            .try_submit_bid(
                &rfq,
                &p.acct,
                &p.id(&self.env),
                &self.bind(p),
                c_pay,
                &self.envelope(),
                &self.bond_proof(rfq, i),
                &ext(&self.env, &self.id, -BOND),
            )
            .map(|r| r.unwrap())
            .map_err(|e| e.unwrap())
    }

    fn try_bid(&self, rfq: u64, i: usize) -> bool {
        let p = &self.s[i];
        self.c
            .try_submit_bid(
                &rfq,
                &p.acct,
                &p.id(&self.env),
                &self.bind(p),
                &self.fresh_c_pay(),
                &self.envelope(),
                &self.bond_proof(rfq, i),
                &ext(&self.env, &self.id, -BOND),
            )
            .is_ok()
    }

    fn bid(&self, rfq: u64, i: usize) {
        assert!(self.try_bid(rfq, i));
    }

    /// An RFQ closed with the three sample bids the award vectors are about.
    fn closed_with_sample_bids(&self, ceiling: Option<Sealed>) -> u64 {
        let rfq = self.create(ceiling);
        for i in 0..3 {
            self.bid_with(rfq, i, &u256(&self.env, &vectors::C_PAYS[i]))
                .unwrap();
        }
        self.close(rfq);
        rfq
    }

    fn award(&self, rfq: u64, i: usize) {
        self.c.award(
            &rfq,
            &self.sid(i),
            &Vec::new(&self.env),
            &any_award_proof(&self.env),
        );
    }

    fn close(&self, rfq: u64) {
        self.env.ledger().set_timestamp(real_close_ts());
        self.c
            .close(&rfq, &BytesN::from_array(&self.env, &REAL_SIG));
    }

    fn sid(&self, i: usize) -> BytesN<32> {
        self.s[i].id(&self.env)
    }

    fn deposit(&self, amount: i128) -> ExtData {
        ext(&self.env, &self.c.address, amount)
    }

    fn hashes(&self, n: u8) -> (BytesN<32>, BytesN<32>) {
        (
            BytesN::from_array(&self.env, &[n; 32]),
            BytesN::from_array(&self.env, &[n + 100; 32]),
        )
    }

    fn anchor_sig(&self, key: &SigningKey, rfq: u64, n: u8) -> BytesN<64> {
        let (report, record) = self.hashes(n);
        sign(
            &self.env,
            key,
            &self.c.anchor_message(&rfq, &report, &record),
        )
    }

    fn rule(&self, rfq: u64, i: usize, upheld: bool) {
        let msg = self.c.ruling_message(&rfq, &self.sid(i), &upheld);
        self.c.rule_mark(
            &rfq,
            &self.sid(i),
            &upheld,
            &sign(&self.env, &self.auditor, &msg),
        );
    }

    fn state(&self, rfq: u64, i: usize) -> BondState {
        let bids = self.c.get_bids(&rfq);
        bids.iter()
            .find(|(id, _)| *id == self.sid(i))
            .unwrap()
            .1
            .bond_state
    }

    fn refund(&self, rfq: u64, i: usize) -> Result<(), Error> {
        self.c
            .try_refund_bond(
                &rfq,
                &self.sid(i),
                &dummy_proof(&self.env),
                &self.deposit(BOND),
            )
            .map(|r| r.unwrap())
            .map_err(|e| e.unwrap())
    }

    fn claim(&self, rfq: u64, i: usize) -> Result<(), Error> {
        self.c
            .try_claim_slashed(
                &rfq,
                &self.sid(i),
                &dummy_proof(&self.env),
                &self.deposit(BOND),
            )
            .map(|r| r.unwrap())
            .map_err(|e| e.unwrap())
    }

    /// An RFQ awarded to supplier 0 with supplier 1 marked invalid.
    fn awarded_with_a_mark(&self) -> u64 {
        let rfq = self.create(None);
        self.bid(rfq, 0);
        self.bid(rfq, 1);
        self.close(rfq);
        self.c.award(
            &rfq,
            &self.sid(0),
            &vec![&self.env, self.sid(1)],
            &any_award_proof(&self.env),
        );
        rfq
    }

    /// Someone sends a bond withdrawal straight to the pool: the money lands without a bid.
    fn stray(&self, amount: i128) {
        self.pool.transact(
            &dummy_proof(&self.env),
            &ext(&self.env, &self.id, -amount),
            &Address::generate(&self.env),
        );
    }

    /// Supplier `i` asks for the stray bond the auditor (or `signer`) signed as `signed_for`'s.
    fn return_stray(
        &self,
        i: usize,
        signer: &SigningKey,
        signed_for: usize,
        note: u32,
        amount: i128,
    ) -> bool {
        let p = &self.s[i];
        let note = U256::from_u32(&self.env, note);
        let msg = self.c.stray_message(&self.sid(signed_for), &note, &amount);
        self.c
            .try_return_stray(
                &p.acct,
                &self.sid(i),
                &self.bind(p),
                &note,
                &amount,
                &sign(&self.env, signer, &msg),
                &dummy_proof(&self.env),
                &self.deposit(amount),
            )
            .is_ok()
    }

    fn held(&self) -> i128 {
        self.token.balance(&self.id)
    }
}

fn last_auth_is(env: &Env, who: &Address) -> bool {
    env.auths().iter().any(|(a, _)| a == who)
}

// ----- Full flows ------------------------------------------------------------------------

#[test]
fn flow_end_to_end_with_real_award_proof() {
    let t = T::with_real_verifier();
    assert_eq!(t.c.get_rfq_count(), 0);
    let rfq = t.closed_with_sample_bids(t.ceiling(&vectors::CEILING_295));
    assert_eq!(t.c.get_rfq_count(), 1);
    assert_eq!(t.held(), 3 * BOND);
    let r = t.c.get_rfq(&rfq);
    assert_eq!((r.status, r.bid_count), (Status::Closed, 3));

    t.c.award(
        &rfq,
        &t.sid(1),
        &Vec::new(&t.env),
        &award_proof(&t.env, &vectors::AWARD_UNDER_CEILING),
    );
    assert!(last_auth_is(&t.env, &t.buyer.acct));
    let r = t.c.get_rfq(&rfq);
    assert_eq!((r.status, r.winner), (Status::Awarded, Some(t.sid(1))));

    let c_pay = u256(&t.env, &vectors::C_PAYS[1]);
    t.c.pay(&rfq, &payment_proof(&t.env, &c_pay), &t.deposit(0));
    assert!(last_auth_is(&t.env, &t.buyer.acct));
    assert_eq!(t.c.get_rfq(&rfq).status, Status::Paid);
    assert_eq!(t.held(), 3 * BOND);

    for i in 0..3 {
        t.c.refund_bond(&rfq, &t.sid(i), &dummy_proof(&t.env), &t.deposit(BOND));
        assert!(last_auth_is(&t.env, &t.s[i].acct));
    }
    assert_eq!(t.held(), 0);

    let (report, record) = t.hashes(7);
    t.c.anchor(&rfq, &report, &record, &t.anchor_sig(&t.auditor, rfq, 7));
    let audit = t.c.get_audit(&rfq).unwrap();
    assert_eq!((audit.report_hash, audit.record_hash), (report, record));
}

// ----- Time and the drand lock -----------------------------------------------------------

#[test]
fn close_round_opens_after_bids_stop() {
    let t = T::new();
    let rfq = t.create(None);
    let r = t.c.get_rfq(&rfq);
    assert_eq!(r.close_round, REAL_ROUND);
    assert!(drand::round_time(r.close_round) >= r.close_ts + LOCK_MARGIN_SECS);
    for ts in [r.close_ts, r.close_ts + 1, r.close_ts + 2] {
        let round = drand::first_round_at_or_after(ts + LOCK_MARGIN_SECS);
        assert!(drand::round_time(round) >= ts + LOCK_MARGIN_SECS);
        assert!(drand::round_time(round - 1) < ts + LOCK_MARGIN_SECS);
    }
}

#[test]
fn bid_after_close_rejected() {
    let t = T::new();
    let rfq = t.create(None);
    t.env.ledger().set_timestamp(real_close_ts());
    assert!(!t.try_bid(rfq, 0));
    assert_eq!(t.held(), 0);
}

#[test]
fn close_too_early_rejected() {
    let t = T::new();
    let rfq = t.create(None);
    t.env.ledger().set_timestamp(real_close_ts() - 1);
    assert_eq!(
        t.c.try_close(&rfq, &BytesN::from_array(&t.env, &REAL_SIG)),
        Err(Ok(Error::TooEarly))
    );
}

#[test]
fn close_with_signature_of_another_round_rejected() {
    let t = T::new();
    let rfq = t
        .try_create(&t.invited(), real_close_ts() + 3, BOND, None)
        .unwrap();
    t.env.ledger().set_timestamp(real_close_ts() + 3);
    assert_eq!(
        t.c.try_close(&rfq, &BytesN::from_array(&t.env, &REAL_SIG)),
        Err(Ok(Error::BadDrandSignature))
    );
}

#[test]
fn close_with_tampered_signature_rejected() {
    let t = T::new();
    let rfq = t.create(None);
    t.env.ledger().set_timestamp(real_close_ts());
    let mut bad = REAL_SIG;
    bad[95] ^= 1;
    assert!(t
        .c
        .try_close(&rfq, &BytesN::from_array(&t.env, &bad))
        .is_err());
    assert_eq!(t.c.get_rfq(&rfq).status, Status::Open);
}

#[test]
fn create_rejects_bad_close_times() {
    let t = T::new();
    let now = t.env.ledger().timestamp();
    for (close, err) in [
        (now + MIN_OPEN_SECS - 1, Error::CloseTooSoon),
        (now + MAX_OPEN_SECS + 1, Error::CloseTooFar),
    ] {
        assert_eq!(t.try_create(&t.invited(), close, BOND, None), Err(err));
    }
    for close in [now + MIN_OPEN_SECS, now + MAX_OPEN_SECS] {
        t.try_create(&t.invited(), close, BOND, None).unwrap();
    }
}

#[test]
fn deadlines_and_rent_last_what_the_docs_say() {
    assert_eq!(MAX_OPEN_SECS, 7_776_000); // 90 days
    assert_eq!(AWARD_WINDOW_SECS, 604_800); // 7 days
    assert_eq!(RULING_WINDOW_SECS, 604_800); // 7 days
    assert_eq!((INSTANCE_THRESHOLD, INSTANCE_BUMP), (103_680, 120_960)); // 6 and 7 days of ledgers
    assert_eq!((ENTRY_THRESHOLD, ENTRY_BUMP), (501_120, 518_400)); // 29 and 30 days of ledgers
}

#[test]
fn invites_from_one_to_ten_suppliers() {
    let t = T::new();
    let mut invited = Vec::new(&t.env);
    let create = |invited: &Vec<BytesN<32>>| t.try_create(invited, real_close_ts(), BOND, None);
    assert_eq!(create(&invited), Err(Error::InvitedCount));
    for i in 0..=MAX_INVITED {
        let id = BytesN::from_array(&t.env, &[i as u8 + 1; 32]);
        t.c.add_supplier(&id, &String::from_str(&t.env, "Filler"));
        invited.push_back(id);
        if i == 0 || i == MAX_INVITED - 1 {
            create(&invited).unwrap();
        }
    }
    assert_eq!(create(&invited), Err(Error::InvitedCount));
}

#[test]
fn sealed_ceiling_is_kept_as_the_buyer_sent_it() {
    let t = T::new();
    let ceiling = t.ceiling(&vectors::C_PAYS[0]);
    let rfq = t.create(ceiling.clone());
    assert!(ceiling.is_some());
    assert_eq!(t.c.get_ceiling(&rfq), ceiling);
    assert_eq!(t.c.get_ceiling(&t.create(None)), None);
}

// ----- Who may bid -----------------------------------------------------------------------

#[test]
fn second_bid_rejected() {
    let t = T::new();
    let rfq = t.create(None);
    t.bid(rfq, 0);
    assert!(!t.try_bid(rfq, 0));
    assert_eq!(t.c.get_rfq(&rfq).bid_count, 1);
    assert_eq!(t.held(), BOND);
}

#[test]
fn not_invited_or_not_listed_rejected() {
    let t = T::new();
    let mut invited = Vec::new(&t.env);
    invited.push_back(t.sid(0));
    let rfq = t.try_create(&invited, real_close_ts(), BOND, None).unwrap();
    assert!(!t.try_bid(rfq, 1));

    let stranger = Party::new(&t.env);
    let mut with_stranger = t.invited();
    with_stranger.push_back(stranger.id(&t.env));
    assert_eq!(
        t.try_create(&with_stranger, real_close_ts(), BOND, None),
        Err(Error::NotListed)
    );
}

#[test]
fn removed_supplier_cannot_bid_nor_win() {
    let t = T::new();
    let rfq = t.create(None);
    t.bid(rfq, 0);
    t.c.remove_supplier(&t.sid(1));
    assert!(last_auth_is(&t.env, &t.admin));
    assert!(!t.try_bid(rfq, 1));

    t.c.remove_supplier(&t.sid(0));
    t.close(rfq);
    assert_eq!(
        t.c.try_award(&rfq, &t.sid(0), &Vec::new(&t.env), &any_award_proof(&t.env)),
        Err(Ok(Error::WinnerNotListed))
    );
    // Its bond is still its own.
    t.c.declare_void(&rfq, &Vec::new(&t.env), &None);
    t.c.refund_bond(&rfq, &t.sid(0), &dummy_proof(&t.env), &t.deposit(BOND));
    assert_eq!(t.held(), 0);

    t.c.add_supplier(&t.sid(1), &String::from_str(&t.env, "Borealis"));
    assert!(t.c.get_supplier(&t.sid(1)).unwrap().active);
    assert_eq!(t.c.get_suppliers().len(), 2);
}

#[test]
fn bid_with_binding_of_another_identity_rejected() {
    let t = T::new();
    let rfq = t.create(None);
    let p = &t.s[0];
    // Signed by supplier 1's key, claimed as supplier 0.
    let forged = t.bind(&Party {
        acct: p.acct.clone(),
        key: t.s[1].key.clone(),
    });
    assert!(t
        .c
        .try_submit_bid(
            &rfq,
            &p.acct,
            &p.id(&t.env),
            &forged,
            &t.fresh_c_pay(),
            &t.envelope(),
            &t.bond_proof(rfq, 0),
            &ext(&t.env, &t.id, -BOND),
        )
        .is_err());
    assert_eq!(t.held(), 0);
}

#[test]
fn bid_needs_the_bidder_account_auth() {
    let t = T::new();
    let rfq = t.create(None);
    t.env.set_auths(&[]);
    assert!(!t.try_bid(rfq, 0));
}

// ----- Amounts and the pool --------------------------------------------------------------

#[test]
fn bond_short_paid_rejected() {
    let t = T::new();
    let rfq = t.create(None);
    t.pool.set_short(&true);
    assert!(!t.try_bid(rfq, 0));
    assert_eq!(t.held(), 0);
}

#[test]
fn bond_with_wrong_amount_or_recipient_rejected() {
    let t = T::new();
    let rfq = t.create(None);
    let p = &t.s[0];
    let other = Address::generate(&t.env);
    for (to, amount, err) in [
        (t.id.clone(), -(BOND - 1), Error::AmountMismatch),
        (t.id.clone(), BOND, Error::AmountMismatch),
        (other, -BOND, Error::WrongRecipient),
    ] {
        assert_eq!(
            t.c.try_submit_bid(
                &rfq,
                &p.acct,
                &p.id(&t.env),
                &t.bind(p),
                &t.fresh_c_pay(),
                &t.envelope(),
                &t.bond_proof(rfq, 0),
                &ext(&t.env, &to, amount),
            ),
            Err(Ok(err))
        );
    }
}

#[test]
fn amounts_outside_pool_limits_rejected() {
    let t = T::new();
    for bond in [MIN - 1, MAX + 1] {
        assert_eq!(
            t.try_create(&t.invited(), real_close_ts(), bond, None),
            Err(Error::InvalidAmount)
        );
    }
    for bond in [MIN, MAX] {
        t.try_create(&t.invited(), real_close_ts(), bond, None)
            .unwrap();
    }
}

#[test]
fn envelope_size_limits() {
    let t = T::new();
    let rfq = t.create(None);
    let p = &t.s[0];
    let max = MAX_ENVELOPE_BYTES as usize;
    for (len, result) in [
        (0, Err(Ok(Error::EnvelopeSize))),
        (max + 1, Err(Ok(Error::EnvelopeSize))),
        (max, Ok(Ok(()))),
    ] {
        let envelope = Bytes::from_slice(&t.env, &std::vec![1u8; len]);
        assert_eq!(
            t.c.try_submit_bid(
                &rfq,
                &p.acct,
                &p.id(&t.env),
                &t.bind(p),
                &t.fresh_c_pay(),
                &envelope,
                &t.bond_proof(rfq, 0),
                &ext(&t.env, &t.id, -BOND),
            ),
            result
        );
    }
}

// ----- Bonds -----------------------------------------------------------------------------

#[test]
fn refund_only_after_decision_and_only_once() {
    let t = T::new();
    let rfq = t.create(None);
    t.bid(rfq, 0);
    assert_eq!(
        t.c.try_refund_bond(&rfq, &t.sid(0), &dummy_proof(&t.env), &t.deposit(BOND)),
        Err(Ok(Error::WrongStatus))
    );
    t.close(rfq);
    assert_eq!(
        t.c.try_refund_bond(&rfq, &t.sid(0), &dummy_proof(&t.env), &t.deposit(BOND)),
        Err(Ok(Error::WrongStatus))
    );
    t.award(rfq, 0);
    t.c.refund_bond(&rfq, &t.sid(0), &dummy_proof(&t.env), &t.deposit(BOND));
    assert!(last_auth_is(&t.env, &t.s[0].acct));
    assert_eq!(
        t.c.try_refund_bond(&rfq, &t.sid(0), &dummy_proof(&t.env), &t.deposit(BOND)),
        Err(Ok(Error::WrongBondState))
    );
    assert_eq!(t.held(), 0);
}

#[test]
fn refund_needs_the_bidder_account_and_exact_amount() {
    let t = T::new();
    let rfq = t.create(None);
    t.bid(rfq, 0);
    t.close(rfq);
    t.award(rfq, 0);
    assert_eq!(
        t.c.try_refund_bond(&rfq, &t.sid(0), &dummy_proof(&t.env), &t.deposit(BOND + 1)),
        Err(Ok(Error::AmountMismatch))
    );
    t.env.set_auths(&[]);
    assert!(t
        .c
        .try_refund_bond(&rfq, &t.sid(0), &dummy_proof(&t.env), &t.deposit(BOND))
        .is_err());
    assert_eq!(t.held(), BOND);
}

#[test]
fn upheld_mark_gives_the_bond_to_the_buyer_only() {
    let t = T::new();
    let rfq = t.awarded_with_a_mark();
    t.rule(rfq, 1, true);
    assert_eq!(t.state(rfq, 1), BondState::Confirmed);
    assert_eq!(t.refund(rfq, 1), Err(Error::WrongBondState));
    assert_eq!(t.claim(rfq, 0), Err(Error::WrongBondState));
    // Not even after the auditor's time is the bond the supplier's again
    t.env
        .ledger()
        .set_timestamp(real_close_ts() + AWARD_WINDOW_SECS + RULING_WINDOW_SECS);
    assert_eq!(t.refund(rfq, 1), Err(Error::WrongBondState));
    t.claim(rfq, 1).unwrap();
    assert!(last_auth_is(&t.env, &t.buyer.acct));
    assert_eq!(t.claim(rfq, 1), Err(Error::WrongBondState));
    assert_eq!(t.held(), BOND);
}

#[test]
fn buyer_cannot_claim_a_marked_bond_before_the_ruling() {
    let t = T::new();
    let rfq = t.awarded_with_a_mark();
    assert_eq!(t.claim(rfq, 1), Err(Error::WrongBondState));
    assert_eq!(t.refund(rfq, 1), Err(Error::WrongBondState));
    assert_eq!(t.held(), 2 * BOND);
}

#[test]
fn false_mark_gives_the_bond_back_to_the_supplier() {
    let t = T::new();
    let rfq = t.awarded_with_a_mark();
    t.rule(rfq, 1, false);
    assert_eq!(t.claim(rfq, 1), Err(Error::WrongBondState));
    t.refund(rfq, 1).unwrap();
    assert!(last_auth_is(&t.env, &t.s[1].acct));
    assert_eq!(t.refund(rfq, 1), Err(Error::WrongBondState));
    assert_eq!(t.held(), BOND);
}

#[test]
fn marked_bond_comes_back_when_the_auditor_does_not_rule() {
    let t = T::new();
    let rfq = t.awarded_with_a_mark();
    let end = real_close_ts() + AWARD_WINDOW_SECS + RULING_WINDOW_SECS;
    let msg = t.c.ruling_message(&rfq, &t.sid(1), &true);
    let sig = sign(&t.env, &t.auditor, &msg);
    t.env.ledger().set_timestamp(end - 1);
    assert_eq!(t.refund(rfq, 1), Err(Error::WrongBondState));
    t.env.ledger().set_timestamp(end);
    assert_eq!(
        t.c.try_rule_mark(&rfq, &t.sid(1), &true, &sig),
        Err(Ok(Error::RulingWindowOver))
    );
    assert_eq!(t.claim(rfq, 1), Err(Error::WrongBondState));
    t.refund(rfq, 1).unwrap();
    assert_eq!(t.held(), BOND);
}

#[test]
fn auditor_can_rule_until_the_last_second() {
    let t = T::new();
    let rfq = t.awarded_with_a_mark();
    t.env
        .ledger()
        .set_timestamp(real_close_ts() + AWARD_WINDOW_SECS + RULING_WINDOW_SECS - 1);
    t.rule(rfq, 1, true);
    t.claim(rfq, 1).unwrap();
}

#[test]
fn ruling_needs_the_auditor_signature_over_that_exact_verdict() {
    let t = T::new();
    let first = t.awarded_with_a_mark();
    t.env.ledger().set_timestamp(real_close_ts() - 3600);
    let rfq = t.awarded_with_a_mark();
    let sig = |key: &SigningKey, rfq: u64, i: usize, upheld: bool| {
        sign(&t.env, key, &t.c.ruling_message(&rfq, &t.sid(i), &upheld))
    };
    for wrong in [
        sig(&t.buyer.key, rfq, 1, true),
        sig(&t.auditor, first, 1, true),
        sig(&t.auditor, rfq, 0, true),
        sig(&t.auditor, rfq, 1, false),
    ] {
        assert!(t.c.try_rule_mark(&rfq, &t.sid(1), &true, &wrong).is_err());
    }
    assert_eq!(t.state(rfq, 1), BondState::Invalid);
    t.rule(rfq, 1, true);
    // The first verdict stands, and an unmarked bid has nothing to rule on
    for i in [0, 1] {
        assert_eq!(
            t.c.try_rule_mark(&rfq, &t.sid(i), &false, &sig(&t.auditor, rfq, i, false)),
            Err(Ok(Error::WrongBondState))
        );
    }
}

#[test]
fn failed_award_leaves_no_mark() {
    let t = T::with_failing_verifier();
    let rfq = t.closed_with_sample_bids(None);
    assert_eq!(
        try_award(&t, rfq, 1, &[0], &vectors::AWARD_NO_CEILING),
        Err(Error::InvalidAwardProof)
    );
    assert_eq!(t.state(rfq, 0), BondState::Held);
}

// ----- Bonds tied to their bid -----------------------------------------------------------

/// The same values are checked in packages/client/test/bond-tag.test.ts.
#[test]
fn bond_tag_note_matches_the_app() {
    let t = T::new();
    let cfg = t.c.get_config();
    let at = Address::from_str(
        &t.env,
        "CCQFVTXHRNU3DLZWVTR246FLEQPE3OM3MT3LXUVSV6M3EXAPMZ5X3WKA",
    );
    let c = TernaRfqClient::new(&t.env, &t.env.register_at(&at, TernaRfq, (cfg,)));
    let note = c.bond_tag_note(&7, &BytesN::from_array(&t.env, &[5u8; 32]));
    assert_eq!(note, u256(&t.env, &vectors::BOND_TAG_NOTE));
}

#[test]
fn bond_proof_of_another_bid_rejected() {
    let t = T::new();
    let rfq = t.create(None);
    let other_rfq = t.create(None);
    let p = &t.s[0];
    for proof in [
        t.bond_proof(rfq, 1),
        t.bond_proof(other_rfq, 0),
        dummy_proof(&t.env),
    ] {
        assert_eq!(
            t.c.try_submit_bid(
                &rfq,
                &p.acct,
                &p.id(&t.env),
                &t.bind(p),
                &t.fresh_c_pay(),
                &t.envelope(),
                &proof,
                &ext(&t.env, &t.id, -BOND),
            ),
            Err(Ok(Error::WrongBondTag))
        );
    }
    assert_eq!(t.held(), 0);
}

#[test]
fn stray_bond_goes_back_to_its_supplier_once() {
    let t = T::new();
    let rfq = t.create(None);
    t.bid(rfq, 1);
    t.stray(BOND);
    assert!(!t.return_stray(2, &t.auditor, 0, 11, BOND));
    assert!(!t.return_stray(0, &t.buyer.key, 0, 11, BOND));
    assert!(t.return_stray(0, &t.auditor, 0, 11, BOND));
    assert!(last_auth_is(&t.env, &t.s[0].acct));
    assert_eq!(t.held(), BOND);

    // A second withdrawal of the same supplier has its own change note
    t.stray(BOND);
    assert!(!t.return_stray(0, &t.auditor, 0, 11, BOND));
    assert!(t.return_stray(0, &t.auditor, 0, 12, BOND));
    assert_eq!(t.held(), BOND);
}

#[test]
fn stray_return_never_reaches_bonds_of_bids() {
    let t = T::new();
    let rfq = t.create(None);
    t.bid(rfq, 0);
    t.bid(rfq, 1);
    assert!(!t.return_stray(0, &t.auditor, 0, 11, BOND));
    t.stray(BOND);
    for amount in [0, -BOND, BOND + 1] {
        assert!(!t.return_stray(0, &t.auditor, 0, 11, amount));
    }
    assert!(t.return_stray(0, &t.auditor, 0, 11, BOND));

    t.c.cancel(&rfq);
    t.refund(rfq, 0).unwrap();
    assert!(!t.return_stray(0, &t.auditor, 0, 12, BOND));
    t.refund(rfq, 1).unwrap();
    assert_eq!(t.held(), 0);
}

#[test]
fn stray_returns_stay_exact_after_a_bond_leaves() {
    let t = T::new();
    let rfq = t.create(None);
    t.bid(rfq, 0);
    t.bid(rfq, 1);
    t.c.cancel(&rfq);
    t.refund(rfq, 0).unwrap();
    // What is left is the bond of the other bid, to the last unit
    assert!(!t.return_stray(0, &t.auditor, 0, 11, 1));
    t.stray(BOND);
    assert!(t.return_stray(0, &t.auditor, 0, 11, BOND));
    t.refund(rfq, 1).unwrap();
    assert_eq!(t.held(), 0);
}

#[test]
fn stray_return_needs_the_supplier_account_auth() {
    let t = T::new();
    t.stray(BOND);
    t.env.set_auths(&[]);
    assert!(!t.return_stray(0, &t.auditor, 0, 11, BOND));
}

#[test]
fn expire_opens_refunds_when_buyer_disappears() {
    let t = T::new();
    let rfq = t.create(None);
    t.bid(rfq, 0);
    t.env
        .ledger()
        .set_timestamp(real_close_ts() + AWARD_WINDOW_SECS - 1);
    assert_eq!(t.c.try_expire(&rfq), Err(Ok(Error::TooEarly)));
    t.env
        .ledger()
        .set_timestamp(real_close_ts() + AWARD_WINDOW_SECS);
    t.c.expire(&rfq);
    assert_eq!(t.c.get_rfq(&rfq).status, Status::Void);
    t.c.refund_bond(&rfq, &t.sid(0), &dummy_proof(&t.env), &t.deposit(BOND));
    assert_eq!(t.held(), 0);
}

#[test]
fn award_window_over_blocks_decisions() {
    let t = T::new();
    let rfq = t.create(None);
    t.bid(rfq, 0);
    t.close(rfq);
    t.env
        .ledger()
        .set_timestamp(real_close_ts() + AWARD_WINDOW_SECS);
    assert_eq!(
        t.c.try_award(&rfq, &t.sid(0), &Vec::new(&t.env), &any_award_proof(&t.env)),
        Err(Ok(Error::AwardWindowOver))
    );
}

#[test]
fn cancel_returns_every_bond() {
    let t = T::new();
    let rfq = t.create(None);
    t.bid(rfq, 0);
    t.c.cancel(&rfq);
    assert!(last_auth_is(&t.env, &t.buyer.acct));
    assert!(!t.try_bid(rfq, 1));
    t.c.refund_bond(&rfq, &t.sid(0), &dummy_proof(&t.env), &t.deposit(BOND));
    assert_eq!(t.held(), 0);
    assert_eq!(t.c.try_cancel(&rfq), Err(Ok(Error::WrongStatus)));
}

#[test]
fn cancel_says_whether_the_envelopes_could_be_opened() {
    let t = T::new();
    for (now, after_close) in [(real_close_ts() - 1, false), (real_close_ts(), true)] {
        t.env.ledger().set_timestamp(real_close_ts() - 3600);
        let rfq_id = t.create(None);
        t.env.ledger().set_timestamp(now);
        t.c.cancel(&rfq_id);
        let event = RfqCancelled {
            rfq_id,
            after_close,
        };
        assert_eq!(t.env.events().all(), [event.to_xdr(&t.env, &t.id)]);
    }
}

// ----- Award rules -----------------------------------------------------------------------

#[test]
fn award_names_only_the_removed_bidders() {
    let t = T::new();
    let rfq_id = t.create(None);
    for i in 0..3 {
        t.bid(rfq_id, i);
    }
    t.close(rfq_id);
    t.c.remove_supplier(&t.sid(1));
    t.award(rfq_id, 0);
    let event = RfqAwarded {
        rfq_id,
        winner: t.sid(0),
        invalid: Vec::new(&t.env),
        delisted: vec![&t.env, t.sid(1)],
    };
    assert_eq!(t.env.events().all(), [event.to_xdr(&t.env, &t.id)]);
}

#[test]
fn award_rules() {
    let t = T::new();
    let rfq = t.create(None);
    t.bid(rfq, 0);
    t.bid(rfq, 1);
    assert_eq!(
        t.c.try_award(&rfq, &t.sid(0), &Vec::new(&t.env), &any_award_proof(&t.env)),
        Err(Ok(Error::WrongStatus))
    );
    t.close(rfq);
    assert_eq!(
        t.c.try_award(
            &rfq,
            &t.sid(0),
            &vec![&t.env, t.sid(0)],
            &any_award_proof(&t.env)
        ),
        Err(Ok(Error::WinnerInvalid))
    );
    assert_eq!(
        t.c.try_award(&rfq, &t.sid(2), &Vec::new(&t.env), &any_award_proof(&t.env)),
        Err(Ok(Error::BidNotFound))
    );
    assert_eq!(
        t.c.try_award(
            &rfq,
            &t.sid(0),
            &vec![&t.env, t.sid(1), t.sid(1)],
            &any_award_proof(&t.env)
        ),
        Err(Ok(Error::DuplicateInvalid))
    );
    t.award(rfq, 0);
    assert!(last_auth_is(&t.env, &t.buyer.acct));
    assert_eq!(
        t.c.try_award(&rfq, &t.sid(1), &Vec::new(&t.env), &any_award_proof(&t.env)),
        Err(Ok(Error::WrongStatus))
    );
}

// ----- Commitments -----------------------------------------------------------------------

#[test]
fn duplicate_c_pay_rejected() {
    let t = T::new();
    let c_pay = t.fresh_c_pay();
    let rfq = t.create(None);
    t.bid_with(rfq, 0, &c_pay).unwrap();
    assert_eq!(t.bid_with(rfq, 1, &c_pay), Err(Error::DuplicateCommitment));
    let other = t.create(None);
    assert_eq!(
        t.bid_with(other, 0, &c_pay),
        Err(Error::DuplicateCommitment)
    );
    assert_eq!(t.held(), BOND);
}

#[test]
fn non_canonical_commitments_rejected() {
    let t = T::new();
    let modulus = {
        // r = (r - 1) + 1, and r - 1 is what the field gives for 0 - 1.
        use soroban_sdk::crypto::bn254::Bn254Fr;
        let n = |v| Bn254Fr::from_u256(U256::from_u32(&t.env, v));
        (n(0) - n(1)).to_u256().add(&U256::from_u32(&t.env, 1))
    };
    let c_pay = t.fresh_c_pay();
    let rfq = t.create(None);
    t.bid_with(rfq, 0, &c_pay).unwrap();
    for alias in [modulus.clone(), c_pay.add(&modulus)] {
        assert_eq!(
            t.bid_with(rfq, 1, &alias),
            Err(Error::NonCanonicalCommitment)
        );
    }
    let ceiling = Sealed {
        commitment: modulus,
        envelope: t.envelope(),
    };
    assert_eq!(
        t.try_create(&t.invited(), real_close_ts(), BOND, Some(ceiling)),
        Err(Error::NonCanonicalCommitment)
    );
}

// ----- Award proof (real proofs, real verifier) ------------------------------------------

fn try_award(t: &T, rfq: u64, i: usize, invalid: &[usize], p: &ProofBytes) -> Result<(), Error> {
    let mut marks = Vec::new(&t.env);
    for m in invalid {
        marks.push_back(t.sid(*m));
    }
    t.c.try_award(&rfq, &t.sid(i), &marks, &award_proof(&t.env, p))
        .map(|r| r.unwrap())
        .map_err(|e| e.unwrap())
}

#[test]
fn award_without_valid_proof_rejected() {
    let t = T::with_real_verifier();
    let rfq = t.closed_with_sample_bids(None);
    let mut tampered = vectors::AWARD_NO_CEILING;
    tampered.a = tampered.c;
    assert_eq!(
        try_award(&t, rfq, 1, &[], &tampered),
        Err(Error::InvalidAwardProof)
    );
    // Not even points of the curve.
    tampered.a = [1u8; 64];
    assert_eq!(
        try_award(&t, rfq, 1, &[], &tampered),
        Err(Error::InvalidAwardProof)
    );
    assert_eq!(t.c.get_rfq(&rfq).status, Status::Closed);
    try_award(&t, rfq, 1, &[], &vectors::AWARD_NO_CEILING).unwrap();
}

#[test]
fn award_proof_with_other_winner_rejected() {
    let t = T::with_real_verifier();
    let rfq = t.closed_with_sample_bids(None);
    for i in [0, 2] {
        assert_eq!(
            try_award(&t, rfq, i, &[], &vectors::AWARD_NO_CEILING),
            Err(Error::InvalidAwardProof)
        );
    }
}

#[test]
fn award_proof_for_other_rfq_rejected() {
    let t = T::with_real_verifier();
    let rfq = t.create(None);
    for i in 0..3 {
        t.bid(rfq, i);
    }
    t.close(rfq);
    assert_eq!(
        try_award(&t, rfq, 1, &[], &vectors::AWARD_NO_CEILING),
        Err(Error::InvalidAwardProof)
    );
}

#[test]
fn award_proof_must_match_the_ceiling() {
    let t = T::with_real_verifier();
    let rfq = t.closed_with_sample_bids(t.ceiling(&vectors::CEILING_250));
    for p in [&vectors::AWARD_NO_CEILING, &vectors::AWARD_UNDER_CEILING] {
        assert_eq!(try_award(&t, rfq, 1, &[], p), Err(Error::InvalidAwardProof));
    }
}

#[test]
fn award_proof_must_match_the_invalid_marks() {
    let t = T::with_real_verifier();
    let rfq = t.closed_with_sample_bids(None);
    // The lowest bid is skipped only if the buyer marks it, in public.
    assert_eq!(
        try_award(&t, rfq, 0, &[], &vectors::AWARD_WITHOUT_LOWEST),
        Err(Error::InvalidAwardProof)
    );
    assert_eq!(
        t.c.get_bids(&rfq).get(1).unwrap().1.bond_state,
        BondState::Held
    );
    try_award(&t, rfq, 0, &[1], &vectors::AWARD_WITHOUT_LOWEST).unwrap();
    assert_eq!(
        t.c.get_bids(&rfq).get(1).unwrap().1.bond_state,
        BondState::Invalid
    );
}

#[test]
fn removed_supplier_with_the_lowest_bid_does_not_block_the_award() {
    let t = T::with_real_verifier();
    let rfq = t.closed_with_sample_bids(None);
    t.c.remove_supplier(&t.sid(1));
    try_award(&t, rfq, 0, &[], &vectors::AWARD_WITHOUT_LOWEST).unwrap();
    // It did nothing wrong: its bond comes back.
    t.c.refund_bond(&rfq, &t.sid(1), &dummy_proof(&t.env), &t.deposit(BOND));
    assert_eq!(t.held(), 2 * BOND);
}

#[test]
fn void_needs_proof_that_nothing_fits() {
    let t = T::with_real_verifier();
    let none = Vec::new(&t.env);
    let void_proof = Some(award_proof(&t.env, &vectors::VOID_UNDER_CEILING));

    let rfq = t.closed_with_sample_bids(t.ceiling(&vectors::CEILING_250));
    assert_eq!(
        t.c.try_declare_void(&rfq, &none, &None),
        Err(Ok(Error::InvalidAwardProof))
    );
    let award = Some(award_proof(&t.env, &vectors::AWARD_UNDER_CEILING));
    assert_eq!(
        t.c.try_declare_void(&rfq, &none, &award),
        Err(Ok(Error::InvalidAwardProof))
    );
    t.c.declare_void(&rfq, &none, &void_proof);
    assert!(last_auth_is(&t.env, &t.buyer.acct));
    assert_eq!(t.c.get_rfq(&rfq).status, Status::Void);
}

#[test]
fn void_while_a_bid_fits_rejected() {
    let t = T::with_real_verifier();
    let rfq = t.closed_with_sample_bids(t.ceiling(&vectors::CEILING_295));
    assert_eq!(
        t.c.try_declare_void(
            &rfq,
            &Vec::new(&t.env),
            &Some(award_proof(&t.env, &vectors::VOID_UNDER_CEILING))
        ),
        Err(Ok(Error::InvalidAwardProof))
    );
}

#[test]
fn void_without_ceiling_only_when_no_bid_counts() {
    let t = T::new();
    let rfq = t.create(None);
    t.bid(rfq, 0);
    t.bid(rfq, 1);
    t.close(rfq);
    let proof = Some(any_award_proof(&t.env));
    assert_eq!(
        t.c.try_declare_void(&rfq, &vec![&t.env, t.sid(0)], &proof),
        Err(Ok(Error::NoCeiling))
    );
    t.c.declare_void(&rfq, &vec![&t.env, t.sid(0), t.sid(1)], &None);
    for i in 0..2 {
        t.rule(rfq, i, true);
        t.c.claim_slashed(&rfq, &t.sid(i), &dummy_proof(&t.env), &t.deposit(BOND));
    }
    assert_eq!(t.held(), 0);
}

#[test]
fn verifier_that_answers_false_blocks_the_award() {
    let t = T::with_failing_verifier();
    let rfq = t.closed_with_sample_bids(None);
    assert_eq!(
        try_award(&t, rfq, 1, &[], &vectors::AWARD_NO_CEILING),
        Err(Error::InvalidAwardProof)
    );
}

// ----- Payment ---------------------------------------------------------------------------

fn awarded(t: &T) -> (u64, U256) {
    let c_pay = t.fresh_c_pay();
    let rfq = t.create(None);
    t.bid_with(rfq, 0, &c_pay).unwrap();
    t.bid(rfq, 1);
    t.close(rfq);
    t.award(rfq, 0);
    (rfq, c_pay)
}

#[test]
fn pay_wrong_commitment_rejected() {
    let t = T::new();
    let (rfq, _) = awarded(&t);
    let loser = t.c.get_bids(&rfq).get(1).unwrap().1.c_pay;
    for note in [loser, t.fresh_c_pay()] {
        assert_eq!(
            t.c.try_pay(&rfq, &payment_proof(&t.env, &note), &t.deposit(0)),
            Err(Ok(Error::WrongPaymentNote))
        );
    }
    assert_eq!(t.c.get_rfq(&rfq).status, Status::Awarded);
}

#[test]
fn pay_with_the_note_as_change_output_rejected() {
    let t = T::new();
    let (rfq, c_pay) = awarded(&t);
    let mut proof = payment_proof(&t.env, &t.fresh_c_pay());
    proof.output_commitment1 = c_pay;
    assert_eq!(
        t.c.try_pay(&rfq, &proof, &t.deposit(0)),
        Err(Ok(Error::WrongPaymentNote))
    );
}

#[test]
fn pay_with_ext_amount_rejected() {
    let t = T::new();
    let (rfq, c_pay) = awarded(&t);
    for amount in [-1, 1, BOND] {
        assert_eq!(
            t.c.try_pay(&rfq, &payment_proof(&t.env, &c_pay), &t.deposit(amount)),
            Err(Ok(Error::PaymentTouchesPublicTokens))
        );
    }
    assert_eq!(t.held(), 2 * BOND);
}

#[test]
fn double_pay_rejected() {
    let t = T::new();
    let (rfq, c_pay) = awarded(&t);
    let proof = payment_proof(&t.env, &c_pay);
    t.c.pay(&rfq, &proof, &t.deposit(0));
    assert_eq!(
        t.c.try_pay(&rfq, &proof, &t.deposit(0)),
        Err(Ok(Error::WrongStatus))
    );
}

#[test]
fn pay_before_award_rejected() {
    let t = T::new();
    let c_pay = t.fresh_c_pay();
    let rfq = t.create(None);
    t.bid_with(rfq, 0, &c_pay).unwrap();
    let proof = payment_proof(&t.env, &c_pay);
    assert_eq!(
        t.c.try_pay(&rfq, &proof, &t.deposit(0)),
        Err(Ok(Error::WrongStatus))
    );
    t.close(rfq);
    assert_eq!(
        t.c.try_pay(&rfq, &proof, &t.deposit(0)),
        Err(Ok(Error::WrongStatus))
    );
}

#[test]
fn pay_by_other_rejected() {
    let t = T::new();
    let (rfq, c_pay) = awarded(&t);
    t.env.set_auths(&[]);
    assert!(t
        .c
        .try_pay(&rfq, &payment_proof(&t.env, &c_pay), &t.deposit(0))
        .is_err());
    assert_eq!(t.c.get_rfq(&rfq).status, Status::Awarded);
}

#[test]
fn awarded_rfq_cannot_be_undone_after_the_window() {
    let t = T::new();
    let (rfq, _) = awarded(&t);
    t.env
        .ledger()
        .set_timestamp(real_close_ts() + AWARD_WINDOW_SECS);
    assert_eq!(t.c.try_expire(&rfq), Err(Ok(Error::WrongStatus)));
    assert_eq!(t.c.try_cancel(&rfq), Err(Ok(Error::WrongStatus)));
}

// ----- Auditor and operator limits -------------------------------------------------------

#[test]
fn anchor_needs_the_auditor_signature() {
    let t = T::new();
    let rfq = t.create(None);
    t.bid(rfq, 0);
    t.close(rfq);
    let (report, record) = t.hashes(7);
    let sig = t.anchor_sig(&t.auditor, rfq, 7);
    assert_eq!(
        t.c.try_anchor(&rfq, &report, &record, &sig),
        Err(Ok(Error::WrongStatus))
    );
    t.award(rfq, 0);
    let not_auditor = t.anchor_sig(&t.s[1].key, rfq, 7);
    assert!(t
        .c
        .try_anchor(&rfq, &report, &record, &not_auditor)
        .is_err());
    // Both hashes are signed.
    assert!(t.c.try_anchor(&rfq, &report, &report, &sig).is_err());
    t.c.anchor(&rfq, &report, &record, &sig);
    // A signature for one RFQ does not anchor another.
    t.env.ledger().set_timestamp(real_close_ts() - 3600);
    let other = t.create(None);
    t.bid(other, 0);
    t.close(other);
    t.award(other, 0);
    assert!(t.c.try_anchor(&other, &report, &record, &sig).is_err());
    assert_eq!(t.c.get_audit(&other), None);
}

#[test]
fn old_anchor_signature_cannot_replace_a_newer_one() {
    let t = T::new();
    let (rfq, _) = awarded(&t);
    let first = t.anchor_sig(&t.auditor, rfq, 1);
    let (r1, a1) = t.hashes(1);
    t.c.anchor(&rfq, &r1, &a1, &first);
    let (r2, a2) = t.hashes(2);
    t.c.anchor(&rfq, &r2, &a2, &t.anchor_sig(&t.auditor, rfq, 2));
    assert!(t.c.try_anchor(&rfq, &r1, &a1, &first).is_err());
    let audit = t.c.get_audit(&rfq).unwrap();
    assert_eq!((audit.seq, audit.report_hash), (2, r2));
}

#[test]
#[should_panic]
fn config_with_amounts_past_64_bits_rejected() {
    let t = T::new();
    let mut cfg = t.c.get_config();
    cfg.max_amount = u64::MAX as i128 + 1;
    t.env.register(TernaRfq, (cfg,));
}

#[test]
fn config_takes_every_ordered_range_up_to_64_bits() {
    let t = T::new();
    let mut cfg = t.c.get_config();
    for (min, max) in [(MIN, MIN), (1, u64::MAX as i128)] {
        (cfg.min_amount, cfg.max_amount) = (min, max);
        t.env.register(TernaRfq, (cfg.clone(),));
    }
}

#[test]
#[should_panic]
fn config_with_the_minimum_over_the_maximum_rejected() {
    let t = T::new();
    let mut cfg = t.c.get_config();
    cfg.max_amount = cfg.min_amount - 1;
    t.env.register(TernaRfq, (cfg,));
}

#[test]
fn supplier_name_size_limits() {
    let t = T::new();
    let max = MAX_NAME_BYTES as usize;
    for (len, result) in [
        (0, Err(Ok(Error::NameTooLong))),
        (max + 1, Err(Ok(Error::NameTooLong))),
        (max, Ok(Ok(()))),
    ] {
        let name = String::from_str(&t.env, &"a".repeat(len));
        assert_eq!(t.c.try_add_supplier(&t.sid(0), &name), result);
    }
}

#[test]
fn removing_a_supplier_frees_its_place() {
    let t = T::new();
    let name = String::from_str(&t.env, "Filler");
    let filler = |i: u32| {
        let mut id = [0xee; 32];
        id[..4].copy_from_slice(&i.to_be_bytes());
        BytesN::from_array(&t.env, &id)
    };
    for i in t.c.get_suppliers().len()..MAX_SUPPLIERS {
        t.c.add_supplier(&filler(i), &name);
    }
    assert_eq!(t.c.get_suppliers().len(), MAX_SUPPLIERS);
    let full = Err(Ok(Error::TooManySuppliers));
    let extra = filler(MAX_SUPPLIERS);
    assert_eq!(t.c.try_add_supplier(&extra, &name), full);

    // Renaming a listed supplier takes no place
    let renamed = String::from_str(&t.env, "Renamed");
    t.c.add_supplier(&t.sid(0), &renamed);
    assert_eq!(t.c.get_suppliers().len(), MAX_SUPPLIERS);

    // Removing twice frees one place, and the name stays readable
    t.c.remove_supplier(&t.sid(0));
    t.c.remove_supplier(&t.sid(0));
    assert_eq!(t.c.get_suppliers().len(), MAX_SUPPLIERS - 1);
    assert!(!t.c.get_suppliers().contains(t.sid(0)));
    let gone = t.c.get_supplier(&t.sid(0)).unwrap();
    assert_eq!((gone.name, gone.active), (renamed.clone(), false));

    // A removed supplier needs a free place to come back
    t.c.add_supplier(&extra, &name);
    assert_eq!(t.c.try_add_supplier(&t.sid(0), &renamed), full);
    t.c.remove_supplier(&extra);
    t.c.add_supplier(&t.sid(0), &renamed);
    assert_eq!(t.c.get_suppliers().len(), MAX_SUPPLIERS);
    assert!(t.c.get_supplier(&t.sid(0)).unwrap().active);
}

#[test]
fn supplier_list_is_admin_only() {
    let t = T::new();
    t.env.set_auths(&[]);
    let p = Party::new(&t.env);
    assert!(t
        .c
        .try_add_supplier(&p.id(&t.env), &String::from_str(&t.env, "Delta"))
        .is_err());
    assert!(t.c.try_remove_supplier(&t.sid(0)).is_err());
}

#[test]
fn writes_pay_rent_for_weeks_not_the_network_maximum() {
    use soroban_sdk::testutils::storage::{Instance as _, Persistent as _};
    let t = T::new();
    let rfq = t.create(None);
    let (entry_ttl, instance_ttl) = t.env.as_contract(&t.id, || {
        (
            t.env
                .storage()
                .persistent()
                .get_ttl(&types::DataKey::Rfq(rfq)),
            t.env.storage().instance().get_ttl(),
        )
    });
    assert_eq!((entry_ttl, instance_ttl), (ENTRY_BUMP, INSTANCE_BUMP));
    assert!(t.env.storage().max_ttl() > ENTRY_BUMP);
}

#[test]
fn buyer_cannot_invite_itself() {
    let t = T::new();
    t.c.add_supplier(&t.buyer.id(&t.env), &String::from_str(&t.env, "Self"));
    let mut invited = t.invited();
    invited.push_back(t.buyer.id(&t.env));
    assert_eq!(
        t.try_create(&invited, real_close_ts(), BOND, None),
        Err(Error::BuyerInvited)
    );
}
