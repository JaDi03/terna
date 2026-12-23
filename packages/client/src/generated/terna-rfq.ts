import { Buffer } from "buffer";
import { Address } from "@stellar/stellar-sdk";
import {
  AssembledTransaction,
  Client as ContractClient,
  type ClientOptions as ContractClientOptions,
  type MethodOptions,
  type Result,
  Spec as ContractSpec,
} from "@stellar/stellar-sdk/contract";
import type {
  u32,
  i32,
  u64,
  i64,
  u128,
  i128,
  u256,
  i256,
  Option,
  Timepoint,
  Duration,
} from "@stellar/stellar-sdk/contract";

if (typeof window !== "undefined") {
  //@ts-ignore Buffer exists
  window.Buffer = window.Buffer || Buffer;
}





export interface Bid {
  /**
 * Throwaway account of the supplier for this RFQ; the only one that can reclaim the bond.
 */
acct: string;
  bond_state: BondState;
  /**
 * Commitment of the pool note that pays this bid if it wins:
 * `Poseidon2(price, supplier note key, blinding; domain 1)`.
 */
c_pay: u256;
  /**
 * Double envelope with the opening of `c_pay`.
 */
envelope: Buffer;
}


export interface Rfq {
  bid_count: u32;
  bond: i128;
  buyer_acct: string;
  /**
 * Public key the apps encrypt the inner envelope layer to, next to the auditor's.
 */
buyer_enc_pk: Buffer;
  buyer_identity: Buffer;
  /**
 * drand quicknet round whose signature opens the time locks.
 */
close_round: u64;
  close_ts: u64;
  drand_sig: Option<Buffer>;
  /**
 * The sealed ceiling, if any, lives under `DataKey::Ceiling`.
 */
has_ceiling: boolean;
  invited: Array<Buffer>;
  /**
 * Hash of the request document (what, quantities, specs, delivery).
 */
request_hash: Buffer;
  status: Status;
  winner: Option<Buffer>;
}


/**
 * What the auditor anchored last. Every earlier anchor stays in the events.
 */
export interface Audit {
  /**
 * Hash of the public record, without them.
 */
record_hash: Buffer;
  /**
 * Hash of the confidential report, with prices and amounts.
 */
report_hash: Buffer;
  /**
 * Number of anchors so far; the next signature must cover `seq + 1`.
 */
seq: u32;
}


/**
 * Deployment settings, fixed at construction.
 */
export interface Config {
  /**
 * Operator: on this contract it manages the supplier list and nothing else.
 */
admin: string;
  /**
 * Public key the apps encrypt the inner envelope layer to; stored for them to read.
 */
auditor_enc_pk: Buffer;
  /**
 * Ed25519 key the auditor signs anchors, rulings and stray bond returns with.
 */
auditor_identity: Buffer;
  /**
 * Groth16 verifier of the award circuit.
 */
award_verifier: string;
  /**
 * Largest amount the pool accepts in one transaction; no bond or payment may exceed it.
 */
max_amount: i128;
  /**
 * Smallest amount the pool accepts in one transaction.
 */
min_amount: i128;
  /**
 * Stellar Private Payments pool that holds every bond and payment.
 */
pool: string;
  /**
 * Token of the pool (USDC SAC).
 */
token: string;
}


/**
 * A sealed ceiling: `Poseidon2(ceiling, salt; domain 0x54)` and its double envelope (drand time
 * lock outside, encrypted to buyer and auditor inside).
 */
export interface Sealed {
  commitment: u256;
  envelope: Buffer;
}

export type Status = {tag: "Open", values: void} | {tag: "Closed", values: void} | {tag: "Awarded", values: void} | {tag: "Paid", values: void} | {tag: "Void", values: void} | {tag: "Cancelled", values: void};


export interface Supplier {
  active: boolean;
  name: string;
}

export type BondState = {tag: "Held", values: void} | {tag: "Refunded", values: void} | {tag: "Invalid", values: void} | {tag: "Confirmed", values: void} | {tag: "Slashed", values: void};

export const Errors = {
  1: {message:"InvalidConfig"},
  2: {message:"NotListed"},
  3: {message:"NameTooLong"},
  4: {message:"TooManySuppliers"},
  5: {message:"InvalidAmount"},
  6: {message:"CloseTooSoon"},
  7: {message:"InvitedCount"},
  8: {message:"DuplicateInvited"},
  9: {message:"BuyerInvited"},
  10: {message:"RfqNotFound"},
  11: {message:"WrongStatus"},
  12: {message:"BidsClosed"},
  13: {message:"NotInvited"},
  14: {message:"AlreadyBid"},
  15: {message:"EnvelopeSize"},
  16: {message:"WrongRecipient"},
  17: {message:"AmountMismatch"},
  18: {message:"TooEarly"},
  19: {message:"BadDrandSignature"},
  20: {message:"BidNotFound"},
  21: {message:"WinnerInvalid"},
  22: {message:"DuplicateInvalid"},
  23: {message:"AwardWindowOver"},
  24: {message:"NonCanonicalCommitment"},
  25: {message:"DuplicateCommitment"},
  26: {message:"WrongPaymentNote"},
  27: {message:"WrongBondState"},
  28: {message:"PaymentTouchesPublicTokens"},
  29: {message:"InvalidAwardProof"},
  30: {message:"NoCeiling"},
  31: {message:"WinnerNotListed"},
  32: {message:"CloseTooFar"},
  33: {message:"WrongBondTag"},
  34: {message:"RulingWindowOver"},
  35: {message:"AlreadyReturned"},
  36: {message:"NothingToReturn"}
}
















export interface Proof {
  asp_membership_root: u256;
  asp_non_membership_root: u256;
  ext_data_hash: Buffer;
  input_gvk_ciphertexts: Array<GvkCiphertext>;
  input_nullifiers: Array<u256>;
  output_commitment0: u256;
  output_commitment1: u256;
  output_gvk_ciphertexts: Array<GvkCiphertext>;
  proof: Groth16Proof;
  public_amount: u256;
  root: u256;
}


export interface ExtData {
  encrypted_output0: Buffer;
  encrypted_output1: Buffer;
  ext_amount: i256;
  recipient: string;
}


export interface Groth16Proof {
  a: Buffer;
  b: Buffer;
  c: Buffer;
}


export interface GvkCiphertext {
  c1: u256;
  c2: u256;
  c3: u256;
  r: BabyJubJubPoint;
}


export interface BabyJubJubPoint {
  x: u256;
  y: u256;
}

export interface Client {
  /**
   * Construct and simulate a pay transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The buyer pays the winner inside the pool. Only a transfer that creates exactly the note
   * the winner committed to goes through: its price, to its key, with nothing public moving.
   */
  pay: ({rfq_id, proof, ext_data}: {rfq_id: u64, proof: Proof, ext_data: ExtData}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a award transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Awards to `winner`, with a proof that it holds the lowest valid bid within the ceiling.
   * Bonds of envelopes in `invalid` wait for the auditor, who opens the same envelopes and
   * rules on each mark (`rule_mark`).
   */
  award: ({rfq_id, winner, invalid, award_proof}: {rfq_id: u64, winner: Buffer, invalid: Array<Buffer>, award_proof: Groth16Proof}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a close transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Records the drand signature of the close round, which opens every time lock.
   */
  close: ({rfq_id, signature}: {rfq_id: u64, signature: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a anchor transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Anchors the hashes of the auditor's confidential report and of the public record, signed
   * with the auditor identity. Anyone may submit them. A later pair replaces the stored one,
   * and an old signature cannot bring an earlier pair back.
   */
  anchor: ({rfq_id, report_hash, record_hash, signature}: {rfq_id: u64, report_hash: Buffer, record_hash: Buffer, signature: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a cancel transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Cancels before an award. Every bond comes back. A cancel after close stays public.
   */
  cancel: ({rfq_id}: {rfq_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a expire transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Anyone, once the award window passed without a decision: the RFQ is void and every bond
   * comes back.
   */
  expire: ({rfq_id}: {rfq_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_rfq transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  get_rfq: ({rfq_id}: {rfq_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Rfq>>>

  /**
   * Construct and simulate a get_bids transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Bids of an RFQ, in invitation order, with the identity that placed each.
   */
  get_bids: ({rfq_id}: {rfq_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Array<readonly [Buffer, Bid]>>>>

  /**
   * Construct and simulate a get_audit transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The last pair of hashes the auditor anchored.
   */
  get_audit: ({rfq_id}: {rfq_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Option<Audit>>>

  /**
   * Construct and simulate a rule_mark transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The auditor's signed verdict on an envelope the buyer marked invalid: upheld, the bond is
   * the buyer's; otherwise it is the supplier's again. Anyone may submit it, once.
   */
  rule_mark: ({rfq_id, identity, upheld, signature}: {rfq_id: u64, identity: Buffer, upheld: boolean, signature: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a create_rfq transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  create_rfq: ({buyer_acct, buyer_identity, bind_sig, buyer_enc_pk, request_hash, invited, close_ts, bond, ceiling}: {buyer_acct: string, buyer_identity: Buffer, bind_sig: Buffer, buyer_enc_pk: Buffer, request_hash: Buffer, invited: Array<Buffer>, close_ts: u64, bond: i128, ceiling: Option<Sealed>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a get_config transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  get_config: (options?: MethodOptions) => Promise<AssembledTransaction<Config>>

  /**
   * Construct and simulate a submit_bid transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Stores the commitment of the note that would pay this bid and its double envelope, and
   * takes the bond from the pool in the same transaction. The withdrawal has to carry the tag
   * of this bid (`bond_tag_note`).
   */
  submit_bid: ({rfq_id, acct, identity, bind_sig, c_pay, envelope, proof, ext_data}: {rfq_id: u64, acct: string, identity: Buffer, bind_sig: Buffer, c_pay: u256, envelope: Buffer, proof: Proof, ext_data: ExtData}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_ceiling transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The buyer's sealed ceiling, if it set one.
   */
  get_ceiling: ({rfq_id}: {rfq_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Option<Sealed>>>

  /**
   * Construct and simulate a refund_bond transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The supplier's own account takes its bond back into its pool note. A bond marked invalid
   * comes back too once the auditor's time to rule passed without a verdict.
   */
  refund_bond: ({rfq_id, identity, proof, ext_data}: {rfq_id: u64, identity: Buffer, proof: Proof, ext_data: ExtData}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a add_supplier transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Adds a supplier, or brings a removed one back. Only listed suppliers can bid or win.
   */
  add_supplier: ({identity, name}: {identity: Buffer, name: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a bind_message transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Message an identity signs to bind a throwaway account to itself on this contract.
   */
  bind_message: ({acct}: {acct: string}, options?: MethodOptions) => Promise<AssembledTransaction<Buffer>>

  /**
   * Construct and simulate a declare_void transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Closes the RFQ without a winner. While any valid bid remains, it takes a proof that none
   * fits under the ceiling; without a ceiling the buyer can only award or cancel.
   */
  declare_void: ({rfq_id, invalid, void_proof}: {rfq_id: u64, invalid: Array<Buffer>, void_proof: Option<Groth16Proof>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_supplier transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  get_supplier: ({identity}: {identity: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Option<Supplier>>>

  /**
   * Construct and simulate a return_stray transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Gives back a bond withdrawal that was sent straight to the pool and reached this contract
   * without a bid. The auditor signs whose it is, from the tag that withdrawal carries;
   * `change_note` is its first output, which tells it apart. Bonds of bids are out of reach.
   */
  return_stray: ({acct, identity, bind_sig, change_note, amount, signature, proof, ext_data}: {acct: string, identity: Buffer, bind_sig: Buffer, change_note: u256, amount: i128, signature: Buffer, proof: Proof, ext_data: ExtData}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a bond_tag_note transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Commitment the second output of a bid's bond withdrawal must have.
   */
  bond_tag_note: ({rfq_id, identity}: {rfq_id: u64, identity: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<u256>>

  /**
   * Construct and simulate a claim_slashed transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The buyer takes the bond of an invalid envelope into its own pool note, once the auditor
   * upheld the mark.
   */
  claim_slashed: ({rfq_id, identity, proof, ext_data}: {rfq_id: u64, identity: Buffer, proof: Proof, ext_data: ExtData}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_rfq_count transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Number of RFQs created. Their ids go from 1 to this number.
   */
  get_rfq_count: (options?: MethodOptions) => Promise<AssembledTransaction<u64>>

  /**
   * Construct and simulate a get_suppliers transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Suppliers on the list now, without the removed ones.
   */
  get_suppliers: (options?: MethodOptions) => Promise<AssembledTransaction<Array<Buffer>>>

  /**
   * Construct and simulate a stray_message transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Message the auditor identity signs to give a stray bond back (`return_stray`).
   */
  stray_message: ({identity, change_note, amount}: {identity: Buffer, change_note: u256, amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Buffer>>

  /**
   * Construct and simulate a anchor_message transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Message the auditor identity signs for the next `anchor` of this RFQ.
   */
  anchor_message: ({rfq_id, report_hash, record_hash}: {rfq_id: u64, report_hash: Buffer, record_hash: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Buffer>>

  /**
   * Construct and simulate a ruling_message transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Message the auditor identity signs to rule on a mark (`rule_mark`).
   */
  ruling_message: ({rfq_id, identity, upheld}: {rfq_id: u64, identity: Buffer, upheld: boolean}, options?: MethodOptions) => Promise<AssembledTransaction<Buffer>>

  /**
   * Construct and simulate a remove_supplier transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Removes a supplier: from now on it cannot bid nor be awarded, and its place on the list
   * is free. Its name stays readable for past RFQs, and bonds it already posted can still be
   * reclaimed.
   */
  remove_supplier: ({identity}: {identity: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

}
export class Client extends ContractClient {
  static override async deploy<T = Client>(
        /** Constructor/Initialization Args for the contract's `__constructor` method */
        {config}: {config: Config},
    /** Options for initializing a Client as well as for calling a method, with extras specific to deploying. */
    options: MethodOptions &
      Omit<ContractClientOptions, "contractId"> & {
        /** The hash of the Wasm blob, which must already be installed on-chain. */
        wasmHash: Buffer | string;
        /** Salt used to generate the contract's ID. Passed through to {@link Operation.createCustomContract}. Default: random. */
        salt?: Buffer | Uint8Array;
        /** The format used to decode `wasmHash`, if it's provided as a string. */
        format?: "hex" | "base64";
      }
  ): Promise<AssembledTransaction<T>> {
    return ContractClient.deploy({config}, options)
  }
  constructor(options: ContractClientOptions) {
    super(
      new ContractSpec([ "AAAAAAAAALFUaGUgYnV5ZXIgcGF5cyB0aGUgd2lubmVyIGluc2lkZSB0aGUgcG9vbC4gT25seSBhIHRyYW5zZmVyIHRoYXQgY3JlYXRlcyBleGFjdGx5IHRoZSBub3RlCnRoZSB3aW5uZXIgY29tbWl0dGVkIHRvIGdvZXMgdGhyb3VnaDogaXRzIHByaWNlLCB0byBpdHMga2V5LCB3aXRoIG5vdGhpbmcgcHVibGljIG1vdmluZy4AAAAAAAADcGF5AAAAAAMAAAAAAAAABnJmcV9pZAAAAAAABgAAAAAAAAAFcHJvb2YAAAAAAAfQAAAABVByb29mAAAAAAAAAAAAAAhleHRfZGF0YQAAB9AAAAAHRXh0RGF0YQAAAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAANBBd2FyZHMgdG8gYHdpbm5lcmAsIHdpdGggYSBwcm9vZiB0aGF0IGl0IGhvbGRzIHRoZSBsb3dlc3QgdmFsaWQgYmlkIHdpdGhpbiB0aGUgY2VpbGluZy4KQm9uZHMgb2YgZW52ZWxvcGVzIGluIGBpbnZhbGlkYCB3YWl0IGZvciB0aGUgYXVkaXRvciwgd2hvIG9wZW5zIHRoZSBzYW1lIGVudmVsb3BlcyBhbmQKcnVsZXMgb24gZWFjaCBtYXJrIChgcnVsZV9tYXJrYCkuAAAABWF3YXJkAAAAAAAABAAAAAAAAAAGcmZxX2lkAAAAAAAGAAAAAAAAAAZ3aW5uZXIAAAAAA+4AAAAgAAAAAAAAAAdpbnZhbGlkAAAAA+oAAAPuAAAAIAAAAAAAAAALYXdhcmRfcHJvb2YAAAAH0AAAAAxHcm90aDE2UHJvb2YAAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAExSZWNvcmRzIHRoZSBkcmFuZCBzaWduYXR1cmUgb2YgdGhlIGNsb3NlIHJvdW5kLCB3aGljaCBvcGVucyBldmVyeSB0aW1lIGxvY2suAAAABWNsb3NlAAAAAAAAAgAAAAAAAAAGcmZxX2lkAAAAAAAGAAAAAAAAAAlzaWduYXR1cmUAAAAAAAPuAAAAYAAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAOlBbmNob3JzIHRoZSBoYXNoZXMgb2YgdGhlIGF1ZGl0b3IncyBjb25maWRlbnRpYWwgcmVwb3J0IGFuZCBvZiB0aGUgcHVibGljIHJlY29yZCwgc2lnbmVkCndpdGggdGhlIGF1ZGl0b3IgaWRlbnRpdHkuIEFueW9uZSBtYXkgc3VibWl0IHRoZW0uIEEgbGF0ZXIgcGFpciByZXBsYWNlcyB0aGUgc3RvcmVkIG9uZSwKYW5kIGFuIG9sZCBzaWduYXR1cmUgY2Fubm90IGJyaW5nIGFuIGVhcmxpZXIgcGFpciBiYWNrLgAAAAAAAAZhbmNob3IAAAAAAAQAAAAAAAAABnJmcV9pZAAAAAAABgAAAAAAAAALcmVwb3J0X2hhc2gAAAAD7gAAACAAAAAAAAAAC3JlY29yZF9oYXNoAAAAA+4AAAAgAAAAAAAAAAlzaWduYXR1cmUAAAAAAAPuAAAAQAAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAFJDYW5jZWxzIGJlZm9yZSBhbiBhd2FyZC4gRXZlcnkgYm9uZCBjb21lcyBiYWNrLiBBIGNhbmNlbCBhZnRlciBjbG9zZSBzdGF5cyBwdWJsaWMuAAAAAAAGY2FuY2VsAAAAAAABAAAAAAAAAAZyZnFfaWQAAAAAAAYAAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAGNBbnlvbmUsIG9uY2UgdGhlIGF3YXJkIHdpbmRvdyBwYXNzZWQgd2l0aG91dCBhIGRlY2lzaW9uOiB0aGUgUkZRIGlzIHZvaWQgYW5kIGV2ZXJ5IGJvbmQKY29tZXMgYmFjay4AAAAABmV4cGlyZQAAAAAAAQAAAAAAAAAGcmZxX2lkAAAAAAAGAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAAAAAAAHZ2V0X3JmcQAAAAABAAAAAAAAAAZyZnFfaWQAAAAAAAYAAAABAAAD6QAAB9AAAAADUmZxAAAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAEhCaWRzIG9mIGFuIFJGUSwgaW4gaW52aXRhdGlvbiBvcmRlciwgd2l0aCB0aGUgaWRlbnRpdHkgdGhhdCBwbGFjZWQgZWFjaC4AAAAIZ2V0X2JpZHMAAAABAAAAAAAAAAZyZnFfaWQAAAAAAAYAAAABAAAD6QAAA+oAAAPtAAAAAgAAA+4AAAAgAAAH0AAAAANCaWQAAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAC1UaGUgbGFzdCBwYWlyIG9mIGhhc2hlcyB0aGUgYXVkaXRvciBhbmNob3JlZC4AAAAAAAAJZ2V0X2F1ZGl0AAAAAAAAAQAAAAAAAAAGcmZxX2lkAAAAAAAGAAAAAQAAA+gAAAfQAAAABUF1ZGl0AAAA",
        "AAAAAAAAAKhUaGUgYXVkaXRvcidzIHNpZ25lZCB2ZXJkaWN0IG9uIGFuIGVudmVsb3BlIHRoZSBidXllciBtYXJrZWQgaW52YWxpZDogdXBoZWxkLCB0aGUgYm9uZCBpcwp0aGUgYnV5ZXInczsgb3RoZXJ3aXNlIGl0IGlzIHRoZSBzdXBwbGllcidzIGFnYWluLiBBbnlvbmUgbWF5IHN1Ym1pdCBpdCwgb25jZS4AAAAJcnVsZV9tYXJrAAAAAAAABAAAAAAAAAAGcmZxX2lkAAAAAAAGAAAAAAAAAAhpZGVudGl0eQAAA+4AAAAgAAAAAAAAAAZ1cGhlbGQAAAAAAAEAAAAAAAAACXNpZ25hdHVyZQAAAAAAA+4AAABAAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAAAAAAAKY3JlYXRlX3JmcQAAAAAACQAAAAAAAAAKYnV5ZXJfYWNjdAAAAAAAEwAAAAAAAAAOYnV5ZXJfaWRlbnRpdHkAAAAAA+4AAAAgAAAAAAAAAAhiaW5kX3NpZwAAA+4AAABAAAAAAAAAAAxidXllcl9lbmNfcGsAAAPuAAAAIAAAAAAAAAAMcmVxdWVzdF9oYXNoAAAD7gAAACAAAAAAAAAAB2ludml0ZWQAAAAD6gAAA+4AAAAgAAAAAAAAAAhjbG9zZV90cwAAAAYAAAAAAAAABGJvbmQAAAALAAAAAAAAAAdjZWlsaW5nAAAAA+gAAAfQAAAABlNlYWxlZAAAAAAAAQAAA+kAAAAGAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAAAAAAAKZ2V0X2NvbmZpZwAAAAAAAAAAAAEAAAfQAAAABkNvbmZpZwAA",
        "AAAAAAAAAM9TdG9yZXMgdGhlIGNvbW1pdG1lbnQgb2YgdGhlIG5vdGUgdGhhdCB3b3VsZCBwYXkgdGhpcyBiaWQgYW5kIGl0cyBkb3VibGUgZW52ZWxvcGUsIGFuZAp0YWtlcyB0aGUgYm9uZCBmcm9tIHRoZSBwb29sIGluIHRoZSBzYW1lIHRyYW5zYWN0aW9uLiBUaGUgd2l0aGRyYXdhbCBoYXMgdG8gY2FycnkgdGhlIHRhZwpvZiB0aGlzIGJpZCAoYGJvbmRfdGFnX25vdGVgKS4AAAAACnN1Ym1pdF9iaWQAAAAAAAgAAAAAAAAABnJmcV9pZAAAAAAABgAAAAAAAAAEYWNjdAAAABMAAAAAAAAACGlkZW50aXR5AAAD7gAAACAAAAAAAAAACGJpbmRfc2lnAAAD7gAAAEAAAAAAAAAABWNfcGF5AAAAAAAADAAAAAAAAAAIZW52ZWxvcGUAAAAOAAAAAAAAAAVwcm9vZgAAAAAAB9AAAAAFUHJvb2YAAAAAAAAAAAAACGV4dF9kYXRhAAAH0AAAAAdFeHREYXRhAAAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAACpUaGUgYnV5ZXIncyBzZWFsZWQgY2VpbGluZywgaWYgaXQgc2V0IG9uZS4AAAAAAAtnZXRfY2VpbGluZwAAAAABAAAAAAAAAAZyZnFfaWQAAAAAAAYAAAABAAAD6AAAB9AAAAAGU2VhbGVkAAA=",
        "AAAAAAAAAKFUaGUgc3VwcGxpZXIncyBvd24gYWNjb3VudCB0YWtlcyBpdHMgYm9uZCBiYWNrIGludG8gaXRzIHBvb2wgbm90ZS4gQSBib25kIG1hcmtlZCBpbnZhbGlkCmNvbWVzIGJhY2sgdG9vIG9uY2UgdGhlIGF1ZGl0b3IncyB0aW1lIHRvIHJ1bGUgcGFzc2VkIHdpdGhvdXQgYSB2ZXJkaWN0LgAAAAAAAAtyZWZ1bmRfYm9uZAAAAAAEAAAAAAAAAAZyZnFfaWQAAAAAAAYAAAAAAAAACGlkZW50aXR5AAAD7gAAACAAAAAAAAAABXByb29mAAAAAAAH0AAAAAVQcm9vZgAAAAAAAAAAAAAIZXh0X2RhdGEAAAfQAAAAB0V4dERhdGEAAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAFRBZGRzIGEgc3VwcGxpZXIsIG9yIGJyaW5ncyBhIHJlbW92ZWQgb25lIGJhY2suIE9ubHkgbGlzdGVkIHN1cHBsaWVycyBjYW4gYmlkIG9yIHdpbi4AAAAMYWRkX3N1cHBsaWVyAAAAAgAAAAAAAAAIaWRlbnRpdHkAAAPuAAAAIAAAAAAAAAAEbmFtZQAAABAAAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAFFNZXNzYWdlIGFuIGlkZW50aXR5IHNpZ25zIHRvIGJpbmQgYSB0aHJvd2F3YXkgYWNjb3VudCB0byBpdHNlbGYgb24gdGhpcyBjb250cmFjdC4AAAAAAAAMYmluZF9tZXNzYWdlAAAAAQAAAAAAAAAEYWNjdAAAABMAAAABAAAADg==",
        "AAAAAAAAAKZDbG9zZXMgdGhlIFJGUSB3aXRob3V0IGEgd2lubmVyLiBXaGlsZSBhbnkgdmFsaWQgYmlkIHJlbWFpbnMsIGl0IHRha2VzIGEgcHJvb2YgdGhhdCBub25lCmZpdHMgdW5kZXIgdGhlIGNlaWxpbmc7IHdpdGhvdXQgYSBjZWlsaW5nIHRoZSBidXllciBjYW4gb25seSBhd2FyZCBvciBjYW5jZWwuAAAAAAAMZGVjbGFyZV92b2lkAAAAAwAAAAAAAAAGcmZxX2lkAAAAAAAGAAAAAAAAAAdpbnZhbGlkAAAAA+oAAAPuAAAAIAAAAAAAAAAKdm9pZF9wcm9vZgAAAAAD6AAAB9AAAAAMR3JvdGgxNlByb29mAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAAAAAAAMZ2V0X3N1cHBsaWVyAAAAAQAAAAAAAAAIaWRlbnRpdHkAAAPuAAAAIAAAAAEAAAPoAAAH0AAAAAhTdXBwbGllcg==",
        "AAAAAAAAAQZHaXZlcyBiYWNrIGEgYm9uZCB3aXRoZHJhd2FsIHRoYXQgd2FzIHNlbnQgc3RyYWlnaHQgdG8gdGhlIHBvb2wgYW5kIHJlYWNoZWQgdGhpcyBjb250cmFjdAp3aXRob3V0IGEgYmlkLiBUaGUgYXVkaXRvciBzaWducyB3aG9zZSBpdCBpcywgZnJvbSB0aGUgdGFnIHRoYXQgd2l0aGRyYXdhbCBjYXJyaWVzOwpgY2hhbmdlX25vdGVgIGlzIGl0cyBmaXJzdCBvdXRwdXQsIHdoaWNoIHRlbGxzIGl0IGFwYXJ0LiBCb25kcyBvZiBiaWRzIGFyZSBvdXQgb2YgcmVhY2guAAAAAAAMcmV0dXJuX3N0cmF5AAAACAAAAAAAAAAEYWNjdAAAABMAAAAAAAAACGlkZW50aXR5AAAD7gAAACAAAAAAAAAACGJpbmRfc2lnAAAD7gAAAEAAAAAAAAAAC2NoYW5nZV9ub3RlAAAAAAwAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAAJc2lnbmF0dXJlAAAAAAAD7gAAAEAAAAAAAAAABXByb29mAAAAAAAH0AAAAAVQcm9vZgAAAAAAAAAAAAAIZXh0X2RhdGEAAAfQAAAAB0V4dERhdGEAAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAAAAAAANX19jb25zdHJ1Y3RvcgAAAAAAAAEAAAAAAAAABmNvbmZpZwAAAAAH0AAAAAZDb25maWcAAAAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAEJDb21taXRtZW50IHRoZSBzZWNvbmQgb3V0cHV0IG9mIGEgYmlkJ3MgYm9uZCB3aXRoZHJhd2FsIG11c3QgaGF2ZS4AAAAAAA1ib25kX3RhZ19ub3RlAAAAAAAAAgAAAAAAAAAGcmZxX2lkAAAAAAAGAAAAAAAAAAhpZGVudGl0eQAAA+4AAAAgAAAAAQAAAAw=",
        "AAAAAAAAAGlUaGUgYnV5ZXIgdGFrZXMgdGhlIGJvbmQgb2YgYW4gaW52YWxpZCBlbnZlbG9wZSBpbnRvIGl0cyBvd24gcG9vbCBub3RlLCBvbmNlIHRoZSBhdWRpdG9yCnVwaGVsZCB0aGUgbWFyay4AAAAAAAANY2xhaW1fc2xhc2hlZAAAAAAAAAQAAAAAAAAABnJmcV9pZAAAAAAABgAAAAAAAAAIaWRlbnRpdHkAAAPuAAAAIAAAAAAAAAAFcHJvb2YAAAAAAAfQAAAABVByb29mAAAAAAAAAAAAAAhleHRfZGF0YQAAB9AAAAAHRXh0RGF0YQAAAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAADtOdW1iZXIgb2YgUkZRcyBjcmVhdGVkLiBUaGVpciBpZHMgZ28gZnJvbSAxIHRvIHRoaXMgbnVtYmVyLgAAAAANZ2V0X3JmcV9jb3VudAAAAAAAAAAAAAABAAAABg==",
        "AAAAAAAAADRTdXBwbGllcnMgb24gdGhlIGxpc3Qgbm93LCB3aXRob3V0IHRoZSByZW1vdmVkIG9uZXMuAAAADWdldF9zdXBwbGllcnMAAAAAAAAAAAAAAQAAA+oAAAPuAAAAIA==",
        "AAAAAAAAAE5NZXNzYWdlIHRoZSBhdWRpdG9yIGlkZW50aXR5IHNpZ25zIHRvIGdpdmUgYSBzdHJheSBib25kIGJhY2sgKGByZXR1cm5fc3RyYXlgKS4AAAAAAA1zdHJheV9tZXNzYWdlAAAAAAAAAwAAAAAAAAAIaWRlbnRpdHkAAAPuAAAAIAAAAAAAAAALY2hhbmdlX25vdGUAAAAADAAAAAAAAAAGYW1vdW50AAAAAAALAAAAAQAAAA4=",
        "AAAAAAAAAEVNZXNzYWdlIHRoZSBhdWRpdG9yIGlkZW50aXR5IHNpZ25zIGZvciB0aGUgbmV4dCBgYW5jaG9yYCBvZiB0aGlzIFJGUS4AAAAAAAAOYW5jaG9yX21lc3NhZ2UAAAAAAAMAAAAAAAAABnJmcV9pZAAAAAAABgAAAAAAAAALcmVwb3J0X2hhc2gAAAAD7gAAACAAAAAAAAAAC3JlY29yZF9oYXNoAAAAA+4AAAAgAAAAAQAAAA4=",
        "AAAAAAAAAENNZXNzYWdlIHRoZSBhdWRpdG9yIGlkZW50aXR5IHNpZ25zIHRvIHJ1bGUgb24gYSBtYXJrIChgcnVsZV9tYXJrYCkuAAAAAA5ydWxpbmdfbWVzc2FnZQAAAAAAAwAAAAAAAAAGcmZxX2lkAAAAAAAGAAAAAAAAAAhpZGVudGl0eQAAA+4AAAAgAAAAAAAAAAZ1cGhlbGQAAAAAAAEAAAABAAAADg==",
        "AAAAAAAAALtSZW1vdmVzIGEgc3VwcGxpZXI6IGZyb20gbm93IG9uIGl0IGNhbm5vdCBiaWQgbm9yIGJlIGF3YXJkZWQsIGFuZCBpdHMgcGxhY2Ugb24gdGhlIGxpc3QKaXMgZnJlZS4gSXRzIG5hbWUgc3RheXMgcmVhZGFibGUgZm9yIHBhc3QgUkZRcywgYW5kIGJvbmRzIGl0IGFscmVhZHkgcG9zdGVkIGNhbiBzdGlsbCBiZQpyZWNsYWltZWQuAAAAAA9yZW1vdmVfc3VwcGxpZXIAAAAAAQAAAAAAAAAIaWRlbnRpdHkAAAPuAAAAIAAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAQAAAAAAAAAAAAAAA0JpZAAAAAAEAAAAV1Rocm93YXdheSBhY2NvdW50IG9mIHRoZSBzdXBwbGllciBmb3IgdGhpcyBSRlE7IHRoZSBvbmx5IG9uZSB0aGF0IGNhbiByZWNsYWltIHRoZSBib25kLgAAAAAEYWNjdAAAABMAAAAAAAAACmJvbmRfc3RhdGUAAAAAB9AAAAAJQm9uZFN0YXRlAAAAAAAAdUNvbW1pdG1lbnQgb2YgdGhlIHBvb2wgbm90ZSB0aGF0IHBheXMgdGhpcyBiaWQgaWYgaXQgd2luczoKYFBvc2VpZG9uMihwcmljZSwgc3VwcGxpZXIgbm90ZSBrZXksIGJsaW5kaW5nOyBkb21haW4gMSlgLgAAAAAAAAVjX3BheQAAAAAAAAwAAAAsRG91YmxlIGVudmVsb3BlIHdpdGggdGhlIG9wZW5pbmcgb2YgYGNfcGF5YC4AAAAIZW52ZWxvcGUAAAAO",
        "AAAAAQAAAAAAAAAAAAAAA1JmcQAAAAANAAAAAAAAAAliaWRfY291bnQAAAAAAAAEAAAAAAAAAARib25kAAAACwAAAAAAAAAKYnV5ZXJfYWNjdAAAAAAAEwAAAE9QdWJsaWMga2V5IHRoZSBhcHBzIGVuY3J5cHQgdGhlIGlubmVyIGVudmVsb3BlIGxheWVyIHRvLCBuZXh0IHRvIHRoZSBhdWRpdG9yJ3MuAAAAAAxidXllcl9lbmNfcGsAAAPuAAAAIAAAAAAAAAAOYnV5ZXJfaWRlbnRpdHkAAAAAA+4AAAAgAAAAOmRyYW5kIHF1aWNrbmV0IHJvdW5kIHdob3NlIHNpZ25hdHVyZSBvcGVucyB0aGUgdGltZSBsb2Nrcy4AAAAAAAtjbG9zZV9yb3VuZAAAAAAGAAAAAAAAAAhjbG9zZV90cwAAAAYAAAAAAAAACWRyYW5kX3NpZwAAAAAAA+gAAAPuAAAAYAAAADtUaGUgc2VhbGVkIGNlaWxpbmcsIGlmIGFueSwgbGl2ZXMgdW5kZXIgYERhdGFLZXk6OkNlaWxpbmdgLgAAAAALaGFzX2NlaWxpbmcAAAAAAQAAAAAAAAAHaW52aXRlZAAAAAPqAAAD7gAAACAAAABBSGFzaCBvZiB0aGUgcmVxdWVzdCBkb2N1bWVudCAod2hhdCwgcXVhbnRpdGllcywgc3BlY3MsIGRlbGl2ZXJ5KS4AAAAAAAAMcmVxdWVzdF9oYXNoAAAD7gAAACAAAAAAAAAABnN0YXR1cwAAAAAH0AAAAAZTdGF0dXMAAAAAAAAAAAAGd2lubmVyAAAAAAPoAAAD7gAAACA=",
        "AAAAAQAAAElXaGF0IHRoZSBhdWRpdG9yIGFuY2hvcmVkIGxhc3QuIEV2ZXJ5IGVhcmxpZXIgYW5jaG9yIHN0YXlzIGluIHRoZSBldmVudHMuAAAAAAAAAAAAAAVBdWRpdAAAAAAAAAMAAAAoSGFzaCBvZiB0aGUgcHVibGljIHJlY29yZCwgd2l0aG91dCB0aGVtLgAAAAtyZWNvcmRfaGFzaAAAAAPuAAAAIAAAADlIYXNoIG9mIHRoZSBjb25maWRlbnRpYWwgcmVwb3J0LCB3aXRoIHByaWNlcyBhbmQgYW1vdW50cy4AAAAAAAALcmVwb3J0X2hhc2gAAAAD7gAAACAAAABCTnVtYmVyIG9mIGFuY2hvcnMgc28gZmFyOyB0aGUgbmV4dCBzaWduYXR1cmUgbXVzdCBjb3ZlciBgc2VxICsgMWAuAAAAAAADc2VxAAAAAAQ=",
        "AAAAAQAAACtEZXBsb3ltZW50IHNldHRpbmdzLCBmaXhlZCBhdCBjb25zdHJ1Y3Rpb24uAAAAAAAAAAAGQ29uZmlnAAAAAAAIAAAASU9wZXJhdG9yOiBvbiB0aGlzIGNvbnRyYWN0IGl0IG1hbmFnZXMgdGhlIHN1cHBsaWVyIGxpc3QgYW5kIG5vdGhpbmcgZWxzZS4AAAAAAAAFYWRtaW4AAAAAAAATAAAAUVB1YmxpYyBrZXkgdGhlIGFwcHMgZW5jcnlwdCB0aGUgaW5uZXIgZW52ZWxvcGUgbGF5ZXIgdG87IHN0b3JlZCBmb3IgdGhlbSB0byByZWFkLgAAAAAAAA5hdWRpdG9yX2VuY19wawAAAAAD7gAAACAAAABLRWQyNTUxOSBrZXkgdGhlIGF1ZGl0b3Igc2lnbnMgYW5jaG9ycywgcnVsaW5ncyBhbmQgc3RyYXkgYm9uZCByZXR1cm5zIHdpdGguAAAAABBhdWRpdG9yX2lkZW50aXR5AAAD7gAAACAAAAAmR3JvdGgxNiB2ZXJpZmllciBvZiB0aGUgYXdhcmQgY2lyY3VpdC4AAAAAAA5hd2FyZF92ZXJpZmllcgAAAAAAEwAAAFVMYXJnZXN0IGFtb3VudCB0aGUgcG9vbCBhY2NlcHRzIGluIG9uZSB0cmFuc2FjdGlvbjsgbm8gYm9uZCBvciBwYXltZW50IG1heSBleGNlZWQgaXQuAAAAAAAACm1heF9hbW91bnQAAAAAAAsAAAA0U21hbGxlc3QgYW1vdW50IHRoZSBwb29sIGFjY2VwdHMgaW4gb25lIHRyYW5zYWN0aW9uLgAAAAptaW5fYW1vdW50AAAAAAALAAAAQFN0ZWxsYXIgUHJpdmF0ZSBQYXltZW50cyBwb29sIHRoYXQgaG9sZHMgZXZlcnkgYm9uZCBhbmQgcGF5bWVudC4AAAAEcG9vbAAAABMAAAAdVG9rZW4gb2YgdGhlIHBvb2wgKFVTREMgU0FDKS4AAAAAAAAFdG9rZW4AAAAAAAAT",
        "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",
        "AAAABQAAAAAAAAAAAAAAClJmcUF3YXJkZWQAAAAAAAEAAAALcmZxX2F3YXJkZWQAAAAABAAAAAAAAAAGcmZxX2lkAAAAAAAGAAAAAQAAAAAAAAAGd2lubmVyAAAAAAPuAAAAIAAAAAAAAAAAAAAAB2ludmFsaWQAAAAD6gAAA+4AAAAgAAAAAAAAAEpCaWRkZXJzIGxlZnQgb3V0IGJlY2F1c2UgdGhlIG9wZXJhdG9yIHJlbW92ZWQgdGhlbSBmcm9tIHRoZSBzdXBwbGllciBsaXN0LgAAAAAACGRlbGlzdGVkAAAD6gAAA+4AAAAgAAAAAAAAAAI=",
        "AAAABQAAAAAAAAAAAAAAClJmcUNyZWF0ZWQAAAAAAAEAAAALcmZxX2NyZWF0ZWQAAAAABwAAAAAAAAAGcmZxX2lkAAAAAAAGAAAAAQAAAAAAAAAOYnV5ZXJfaWRlbnRpdHkAAAAAA+4AAAAgAAAAAAAAAAAAAAAHaW52aXRlZAAAAAPqAAAD7gAAACAAAAAAAAAAAAAAAAhjbG9zZV90cwAAAAYAAAAAAAAAAAAAAAtjbG9zZV9yb3VuZAAAAAAGAAAAAAAAAAAAAAAEYm9uZAAAAAsAAAAAAAAAAAAAAAtoYXNfY2VpbGluZwAAAAABAAAAAAAAAAI=",
        "AAAABQAAAAAAAAAAAAAAC0JvbmRTbGFzaGVkAAAAAAEAAAAMYm9uZF9zbGFzaGVkAAAAAgAAAAAAAAAGcmZxX2lkAAAAAAAGAAAAAQAAAAAAAAAIaWRlbnRpdHkAAAPuAAAAIAAAAAEAAAAC",
        "AAAABQAAAAAAAAAAAAAADEJpZFN1Ym1pdHRlZAAAAAEAAAANYmlkX3N1Ym1pdHRlZAAAAAAAAAMAAAAAAAAABnJmcV9pZAAAAAAABgAAAAEAAAAAAAAACGlkZW50aXR5AAAD7gAAACAAAAABAAAAAAAAAAVjX3BheQAAAAAAAAwAAAAAAAAAAg==",
        "AAAABQAAAAAAAAAAAAAADEJvbmRSZWZ1bmRlZAAAAAEAAAANYm9uZF9yZWZ1bmRlZAAAAAAAAAIAAAAAAAAABnJmcV9pZAAAAAAABgAAAAEAAAAAAAAACGlkZW50aXR5AAAD7gAAACAAAAABAAAAAg==",
        "AAAABQAAAAAAAAAAAAAADFJmcUNhbmNlbGxlZAAAAAEAAAANcmZxX2NhbmNlbGxlZAAAAAAAAAIAAAAAAAAABnJmcV9pZAAAAAAABgAAAAEAAABCVHJ1ZSB3aGVuIHRoZSBidXllciBjYW5jZWxsZWQgYWZ0ZXIgdGhlIGVudmVsb3BlcyBjb3VsZCBiZSBvcGVuZWQuAAAAAAALYWZ0ZXJfY2xvc2UAAAAAAQAAAAAAAAAC",
        "AAAABQAAAAAAAAAAAAAADUF1ZGl0QW5jaG9yZWQAAAAAAAABAAAADmF1ZGl0X2FuY2hvcmVkAAAAAAAEAAAAAAAAAAZyZnFfaWQAAAAAAAYAAAABAAAAAAAAAANzZXEAAAAABAAAAAAAAAAAAAAAC3JlcG9ydF9oYXNoAAAAA+4AAAAgAAAAAAAAAAAAAAALcmVjb3JkX2hhc2gAAAAD7gAAACAAAAAAAAAAAg==",
        "AAAABQAAAElBIGJvbmQgdGhhdCByZWFjaGVkIHRoZSBjb250cmFjdCB3aXRob3V0IGEgYmlkIHdlbnQgYmFjayB0byBpdHMgc3VwcGxpZXIuAAAAAAAAAAAAAA1TdHJheVJldHVybmVkAAAAAAAAAQAAAA5zdHJheV9yZXR1cm5lZAAAAAAAAwAAAAAAAAAIaWRlbnRpdHkAAAPuAAAAIAAAAAEAAAAAAAAAC2NoYW5nZV9ub3RlAAAAAAwAAAAAAAAAAAAAAAZhbW91bnQAAAAAAAsAAAAAAAAAAg==",
        "AAAABQAAAAAAAAAAAAAADVN1cHBsaWVyQWRkZWQAAAAAAAABAAAADnN1cHBsaWVyX2FkZGVkAAAAAAACAAAAAAAAAAhpZGVudGl0eQAAA+4AAAAgAAAAAQAAAAAAAAAEbmFtZQAAABAAAAAAAAAAAg==",
        "AAAABQAAAAAAAAAAAAAAD1N1cHBsaWVyUmVtb3ZlZAAAAAABAAAAEHN1cHBsaWVyX3JlbW92ZWQAAAABAAAAAAAAAAhpZGVudGl0eQAAA+4AAAAgAAAAAQAAAAI=",
        "AAAAAQAAAAAAAAAAAAAABVByb29mAAAAAAAACwAAAAAAAAATYXNwX21lbWJlcnNoaXBfcm9vdAAAAAAMAAAAAAAAABdhc3Bfbm9uX21lbWJlcnNoaXBfcm9vdAAAAAAMAAAAAAAAAA1leHRfZGF0YV9oYXNoAAAAAAAD7gAAACAAAAAAAAAAFWlucHV0X2d2a19jaXBoZXJ0ZXh0cwAAAAAAA+oAAAfQAAAADUd2a0NpcGhlcnRleHQAAAAAAAAAAAAAEGlucHV0X251bGxpZmllcnMAAAPqAAAADAAAAAAAAAASb3V0cHV0X2NvbW1pdG1lbnQwAAAAAAAMAAAAAAAAABJvdXRwdXRfY29tbWl0bWVudDEAAAAAAAwAAAAAAAAAFm91dHB1dF9ndmtfY2lwaGVydGV4dHMAAAAAA+oAAAfQAAAADUd2a0NpcGhlcnRleHQAAAAAAAAAAAAABXByb29mAAAAAAAH0AAAAAxHcm90aDE2UHJvb2YAAAAAAAAADXB1YmxpY19hbW91bnQAAAAAAAAMAAAAAAAAAARyb290AAAADA==",
        "AAAAAQAAAAAAAAAAAAAAB0V4dERhdGEAAAAABAAAAAAAAAARZW5jcnlwdGVkX291dHB1dDAAAAAAAAAOAAAAAAAAABFlbmNyeXB0ZWRfb3V0cHV0MQAAAAAAAA4AAAAAAAAACmV4dF9hbW91bnQAAAAAAA0AAAAAAAAACXJlY2lwaWVudAAAAAAAABM=",
        "AAAAAQAAAAAAAAAAAAAADEdyb3RoMTZQcm9vZgAAAAMAAAAAAAAAAWEAAAAAAAPuAAAAQAAAAAAAAAABYgAAAAAAA+4AAACAAAAAAAAAAAFjAAAAAAAD7gAAAEA=",
        "AAAAAQAAAAAAAAAAAAAADUd2a0NpcGhlcnRleHQAAAAAAAAEAAAAAAAAAAJjMQAAAAAADAAAAAAAAAACYzIAAAAAAAwAAAAAAAAAAmMzAAAAAAAMAAAAAAAAAAFyAAAAAAAH0AAAAA9CYWJ5SnViSnViUG9pbnQA",
        "AAAAAQAAAAAAAAAAAAAAD0JhYnlKdWJKdWJQb2ludAAAAAACAAAAAAAAAAF4AAAAAAAADAAAAAAAAAABeQAAAAAAAAw=" ]),
      options
    )
  }
  public readonly fromJSON = {
    pay: this.txFromJSON<Result<void>>,
        award: this.txFromJSON<Result<void>>,
        close: this.txFromJSON<Result<void>>,
        anchor: this.txFromJSON<Result<void>>,
        cancel: this.txFromJSON<Result<void>>,
        expire: this.txFromJSON<Result<void>>,
        get_rfq: this.txFromJSON<Result<Rfq>>,
        get_bids: this.txFromJSON<Result<Array<readonly [Buffer, Bid]>>>,
        get_audit: this.txFromJSON<Option<Audit>>,
        rule_mark: this.txFromJSON<Result<void>>,
        create_rfq: this.txFromJSON<Result<u64>>,
        get_config: this.txFromJSON<Config>,
        submit_bid: this.txFromJSON<Result<void>>,
        get_ceiling: this.txFromJSON<Option<Sealed>>,
        refund_bond: this.txFromJSON<Result<void>>,
        add_supplier: this.txFromJSON<Result<void>>,
        bind_message: this.txFromJSON<Buffer>,
        declare_void: this.txFromJSON<Result<void>>,
        get_supplier: this.txFromJSON<Option<Supplier>>,
        return_stray: this.txFromJSON<Result<void>>,
        bond_tag_note: this.txFromJSON<u256>,
        claim_slashed: this.txFromJSON<Result<void>>,
        get_rfq_count: this.txFromJSON<u64>,
        get_suppliers: this.txFromJSON<Array<Buffer>>,
        stray_message: this.txFromJSON<Buffer>,
        anchor_message: this.txFromJSON<Buffer>,
        ruling_message: this.txFromJSON<Buffer>,
        remove_supplier: this.txFromJSON<Result<void>>
  }
}