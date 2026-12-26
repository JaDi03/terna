import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { bidContext, closedRound, openBid } from "./bid-envelope.ts";
import type { CallStage, ContractCaller } from "./contract-call.ts";
import { bindMessage } from "./create-rfq.ts";
import { fromHex } from "./hex.ts";
import { companyId, type CompanyKeys } from "./keys.ts";
import type { Network } from "./network.ts";
import { askTwo, WitnessError } from "./nodes.ts";
import { openBids } from "./open-bids.ts";
import { joinNotes, PoolError, type Payment, type PoolProof, type PoolWallet } from "./private-pool.ts";
import type { BidView, RfqReader, RfqView } from "./rfq.ts";
import type { TernaServer } from "./server.ts";
import { returnedNotes, type SignedStray } from "./stray.ts";
import { agreedBids } from "./witness.ts";

export type SettleStage = "proving" | CallStage;

export type SettleProblem = "not-payable" | "cannot-open" | "refused" | "unconfirmed";

export class SettleError extends Error {
  readonly problem: SettleProblem;

  constructor(problem: SettleProblem) {
    super(`settle: ${problem}`);
    this.problem = problem;
  }
}

/** The pool changes while a proof is made; a second proof on fresh state settles it. */
const PROOF_ATTEMPTS = 2;

/** From the bid deadline: 7 days to award and 7 more for the auditor to rule on invalid marks. */
const RULING_ENDS_MS = 14 * 24 * 3600 * 1000;

/** When a deposit marked invalid goes back to its supplier if the auditor has not ruled. */
export const rulingEnds = (rfq: Pick<RfqView, "closesAt">): Date => new Date(rfq.closesAt.getTime() + RULING_ENDS_MS);

/**
 * Whether `company` can take the deposit of `bid` now: the supplier its own, or the buyer that of an
 * invalid bid once the auditor confirmed the mark.
 */
export function canTakeDeposit(
  rfq: Pick<RfqView, "phase" | "buyer" | "closesAt">,
  bid: Pick<BidView, "supplier" | "bond">,
  company: string,
  now = new Date(),
): boolean {
  if (bid.bond === "Confirmed") return company === rfq.buyer;
  if (company !== bid.supplier) return false;
  if (bid.bond === "Invalid") return now >= rulingEnds(rfq);
  return bid.bond === "Held" && ["awarded", "paid", "void", "cancelled"].includes(rfq.phase);
}

const idOf = (rfqId: number) => nativeToScVal(BigInt(rfqId), { type: "u64" });

/** Moves the money of a decided RFQ: the payment to the winner and the bid deposits. */
export class Settler {
  readonly #network: Network;
  readonly #reader: RfqReader;
  readonly #caller: ContractCaller;
  readonly #server: TernaServer;

  constructor(network: Network, reader: RfqReader, caller: ContractCaller, server: TernaServer) {
    this.#server = server;
    this.#network = network;
    this.#reader = reader;
    this.#caller = caller;
  }

  /**
   * Pays the winner exactly what it offered, which has to be what is `shown` on screen. The proof alone moves the
   * money, so everything in it is settled before it is made. Returns its transaction, or null if only the payment
   * was found: on the RFQ, or in the pool when its proof got there without the contract.
   */
  pay(
    keys: CompanyKeys,
    wallet: PoolWallet,
    rfqId: number,
    shown: { supplier: string; price: bigint },
    onStage: (stage: SettleStage) => void,
  ): Promise<string | null> {
    onStage("proving");
    return wallet.alone(() => this.#pay(keys, wallet, rfqId, shown, onStage));
  }

  async #pay(
    keys: CompanyKeys,
    wallet: PoolWallet,
    rfqId: number,
    shown: { supplier: string; price: bigint },
    onStage: (stage: SettleStage) => void,
  ): Promise<string | null> {
    const { rfq, bids } = await agreedBids(this.#reader, rfqId);
    if (rfq.phase === "paid") return null;
    const { winner } = rfq;
    if (rfq.phase !== "awarded" || winner === null) throw new SettleError("not-payable");
    const winning = bids.filter(({ supplier }) => supplier === winner);
    // A supplier removed after the award is still owed its payment
    const [opened] = await openBids(this.#network, rfq, winning, [winner], keys.encryptionSeed);
    if (!opened?.secret || opened.standing !== "valid") throw new SettleError("cannot-open");
    const { price, noteKey, blinding, noteEncryptionKey } = opened.secret;
    if (winner !== shown.supplier || price !== shown.price) throw new WitnessError();

    const account = await keys.throwawayAccount("buy", rfq.requestHash);
    await joinNotes(this.#caller, this.#network, this.#server, keys, wallet, price);
    const payment: Payment = { amount: price, noteKey, blinding };
    const prove = () =>
      wallet.provePayment(payment, noteEncryptionKey).catch((error: unknown) => {
        if (error instanceof PoolError || error instanceof WitnessError) throw error;
        // The winner may have given a key nobody can encrypt to; it finds its note without the notice
        return wallet.provePayment(payment, wallet.noteEncryptionKey);
      });
    return this.#send("pay", [idOf(rfqId)], account, prove, onStage, async () => {
      const seen = await askTwo(this.#reader.nodes, (node) => node.rfq(rfqId));
      return seen.every(({ phase }) => phase === "paid") || wallet.wasPaid(payment);
    });
  }

  /** Takes a bid deposit into this company's private balance. */
  takeDeposit(
    keys: CompanyKeys,
    wallet: PoolWallet,
    rfqId: number,
    supplier: string,
    onStage: (stage: SettleStage) => void,
  ): Promise<string | null> {
    onStage("proving");
    return wallet.alone(() => this.#takeDeposit(keys, wallet, rfqId, supplier, onStage));
  }

  async #takeDeposit(
    keys: CompanyKeys,
    wallet: PoolWallet,
    rfqId: number,
    supplier: string,
    onStage: (stage: SettleStage) => void,
  ): Promise<string | null> {
    const bidOf = async () => (await this.#reader.bids(rfqId)).find((bid) => bid.supplier === supplier);
    const [rfq, bid] = await Promise.all([this.#reader.rfq(rfqId), bidOf()]);
    const company = companyId(keys);
    if (!bid || !canTakeDeposit(rfq, bid, company)) throw new SettleError("not-payable");
    const own = supplier === company;
    const account = await (own
      ? keys.throwawayAccount("bid", String(rfqId))
      : keys.throwawayAccount("buy", rfq.requestHash));
    const taken = own ? "Refunded" : "Slashed";
    return this.#send(
      own ? "refund_bond" : "claim_slashed",
      [idOf(rfqId), xdr.ScVal.scvBytes(fromHex(supplier))],
      account,
      () => wallet.proveDeposit(rfq.bond),
      onStage,
      async () => (await bidOf())?.bond === taken,
    );
  }

  /** Takes back a deposit of this company that reached the contract without its bid. */
  async takeStray(
    keys: CompanyKeys,
    wallet: PoolWallet,
    rfqId: number,
    { changeNote, amount, signature }: SignedStray,
    onStage: (stage: SettleStage) => void,
  ): Promise<string | null> {
    const contract = this.#network.rfqContract;
    const account = await keys.throwawayAccount("bid", String(rfqId));
    const args = [
      Address.fromString(account.publicKey()).toScVal(),
      xdr.ScVal.scvBytes(keys.identity.rawPublicKey()),
      xdr.ScVal.scvBytes(keys.identity.sign(bindMessage(contract, account.publicKey()))),
      nativeToScVal(changeNote, { type: "u256" }),
      nativeToScVal(amount, { type: "i128" }),
      xdr.ScVal.scvBytes(signature),
    ];
    return wallet.alone(() =>
      this.#send("return_stray", args, account, () => wallet.proveDeposit(amount), onStage, async () =>
        (await returnedNotes(this.#network, companyId(keys))).has(changeNote),
      ),
    );
  }

  /**
   * Adds to the balance the payments of the RFQs this company won, from its own envelopes: a buyer that
   * pays, through the contract or straight in the pool, cannot hide the money with an unreadable notice.
   * One that fails does not stop the others.
   */
  async collectPayments(keys: CompanyKeys, wallet: PoolWallet, rfqs: RfqView[]): Promise<void> {
    const failures: unknown[] = [];
    for (const rfq of rfqs) {
      await this.#collect(keys, wallet, rfq).catch((error: unknown) => failures.push(error));
    }
    if (failures.length > 0) throw new AggregateError(failures, "some payments were not looked at");
  }

  async #collect(keys: CompanyKeys, wallet: PoolWallet, rfq: RfqView): Promise<void> {
    const company = companyId(keys);
    if (!["awarded", "paid"].includes(rfq.phase) || rfq.winner !== company || !rfq.drandSignature) return;
    const bid = (await this.#reader.bids(rfq.id)).find(({ supplier }) => supplier === company);
    if (!bid) return;
    const context = bidContext(this.#network.rfqContract, rfq.id, company);
    const drand = closedRound(rfq.drandRound, rfq.drandSignature);
    const secret = await openBid(bid.envelope, keys.encryptionSeed, context, drand);
    if (!secret) return;
    const added = await wallet.addNote(secret.price, secret.blinding);
    if (!added && rfq.phase === "paid") throw new Error("the pool does not show this payment yet");
  }

  async #send(
    method: string,
    before: xdr.ScVal[],
    account: Parameters<ContractCaller["call"]>[3],
    prove: () => Promise<PoolProof | null>,
    onStage: (stage: SettleStage) => void,
    done: () => Promise<boolean>,
  ): Promise<string | null> {
    for (let attempt = 1; ; attempt++) {
      onStage("proving");
      const proven = await prove();
      if (!proven) return null;
      const { proof, extData } = proven;
      const args = [
        ...before,
        xdr.ScVal.fromXdr(proof, "base64"),
        xdr.ScVal.fromXdr(extData, "base64"),
      ];
      const result = await this.#caller.call(this.#network.rfqContract, method, args, account, onStage);
      if (result.status === "confirmed") return result.transaction;
      const settled = await done().catch(() => {
        throw new SettleError("unconfirmed");
      });
      if (settled) return null;
      if (result.status === "unknown") throw new SettleError("unconfirmed");
      if (attempt === PROOF_ATTEMPTS) throw new SettleError("refused");
    }
  }
}
