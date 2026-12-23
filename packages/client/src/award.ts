import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import type { CallStage, ContractCaller } from "./contract-call.ts";
import { fromHex } from "./hex.ts";
import type { CompanyKeys } from "./keys.ts";
import type { Network } from "./network.ts";
import { lowestBids, openBids, type OpenedBid } from "./open-bids.ts";
import type { RfqReader, RfqView } from "./rfq.ts";
import { agreedBids } from "./witness.ts";

export type AwardStage = "proving" | CallStage;

export type AwardProblem = "already-decided" | "bids-changed" | "window-over" | "refused" | "unconfirmed";

export class AwardError extends Error {
  readonly problem: AwardProblem;

  constructor(problem: AwardProblem) {
    super(`award: ${problem}`);
    this.problem = problem;
  }
}

/** Inputs of circuits/terna-award/award.circom, by signal name. */
export type AwardInputs = Record<string, string[]>;

/** Proves the award on this device: 256 bytes, points a, b and c as the contract reads them. */
export type AwardProver = (inputs: AwardInputs) => Promise<Uint8Array<ArrayBuffer>>;

/** Bid slots of the circuit; a slot is the supplier's place in the invitation list. */
const SLOTS = 10;
const AWARD_WINDOW_OVER = 23;

export function awardInputs(
  network: Pick<Network, "minAmount" | "maxAmount">,
  invited: string[],
  bids: OpenedBid[],
  winner: string,
): AwardInputs {
  const slots = Array.from({ length: SLOTS }, (_, slot) => bids.find(({ supplier }) => supplier === invited[slot]));
  const each = (value: (bid: OpenedBid) => bigint) => slots.map((bid) => (bid ? value(bid) : 0n).toString());
  // What a bid that does not count says is left out of the proof
  const secret = (value: (secret: NonNullable<OpenedBid["secret"]>) => bigint) =>
    each(({ standing, secret }) => (standing === "valid" && secret ? value(secret) : 0n));
  return {
    cPay: each(({ commitment }) => commitment),
    valid: each(({ standing }) => (standing === "valid" ? 1n : 0n)),
    hasCeiling: ["0"],
    ceilingCommitment: ["0"],
    winner: [invited.indexOf(winner).toString()],
    minAmount: [network.minAmount.toString()],
    maxAmount: [network.maxAmount.toString()],
    mode: ["0"],
    price: secret(({ price }) => price),
    notePk: secret(({ noteKey }) => noteKey),
    blinding: secret(({ blinding }) => blinding),
    ceiling: ["0"],
    ceilingSalt: ["0"],
  };
}

const bytes = (hex: string) => xdr.ScVal.scvBytes(fromHex(hex));

export class Awarder {
  readonly #network: Network;
  readonly #reader: RfqReader;
  readonly #caller: ContractCaller;

  constructor(network: Network, reader: RfqReader, caller: ContractCaller) {
    this.#network = network;
    this.#reader = reader;
    this.#caller = caller;
  }

  /** Awards to one of the lowest valid bids. Returns its transaction, or null if only the award was found on chain. */
  async award(
    keys: CompanyKeys,
    rfqId: number,
    winner: string,
    prove: AwardProver,
    onStage: (stage: AwardStage) => void,
  ): Promise<string | null> {
    onStage("proving");
    const { rfq, bids } = await this.#open(keys, rfqId);
    if (!lowestBids(bids).includes(winner)) throw new AwardError("bids-changed");
    const proof = await prove(awardInputs(this.#network, rfq.invited, bids, winner));
    const part = (from: number, to: number) => xdr.ScVal.scvBytes(proof.slice(from, to));
    const args = [
      nativeToScVal(BigInt(rfqId), { type: "u64" }),
      bytes(winner),
      invalidOf(bids),
      nativeToScVal({ a: part(0, 64), b: part(64, 192), c: part(192, 256) }, { type: { a: ["symbol"], b: ["symbol"], c: ["symbol"] } }),
    ];
    return this.#decide(keys, rfq, "award", args, onStage, (now) => now.winner === winner);
  }

  /** Ends an RFQ that got no valid bid. */
  async closeWithoutAward(keys: CompanyKeys, rfqId: number, onStage: (stage: CallStage) => void): Promise<string | null> {
    const { rfq, bids } = await this.#open(keys, rfqId);
    if (lowestBids(bids).length > 0) throw new AwardError("bids-changed");
    const args = [nativeToScVal(BigInt(rfqId), { type: "u64" }), invalidOf(bids), xdr.ScVal.scvVoid()];
    return this.#decide(keys, rfq, "declare_void", args, onStage, (now) => now.phase === "void");
  }

  /** Reads everything again: the supplier list may have changed since the buyer opened the page. */
  async #open(keys: CompanyKeys, rfqId: number): Promise<{ rfq: RfqView; bids: OpenedBid[] }> {
    const [{ rfq, bids }, approved] = await Promise.all([agreedBids(this.#reader, rfqId), this.#reader.approvedSuppliers()]);
    if (rfq.phase !== "closed") throw new AwardError("already-decided");
    return { rfq, bids: await openBids(this.#network, rfq, bids, approved, keys.encryptionSeed) };
  }

  async #decide(
    keys: CompanyKeys,
    rfq: RfqView,
    method: "award" | "declare_void",
    args: xdr.ScVal[],
    onStage: (stage: CallStage) => void,
    done: (now: RfqView) => boolean,
  ): Promise<string | null> {
    const account = await keys.throwawayAccount("buy", rfq.requestHash);
    const result = await this.#caller.call(this.#network.rfqContract, method, args, account, onStage);
    if (result.status === "confirmed") return result.transaction;
    const { rfq: now } = await agreedBids(this.#reader, rfq.id).catch(() => {
      throw new AwardError("unconfirmed");
    });
    if (done(now)) return null;
    if (now.phase !== "closed") throw new AwardError("already-decided");
    if (result.status === "unknown") throw new AwardError("unconfirmed");
    throw new AwardError(result.status === "refused" && result.code === AWARD_WINDOW_OVER ? "window-over" : "refused");
  }
}

const invalidOf = (bids: OpenedBid[]) =>
  xdr.ScVal.scvVec(bids.filter(({ standing }) => standing === "invalid").map(({ supplier }) => bytes(supplier)));
