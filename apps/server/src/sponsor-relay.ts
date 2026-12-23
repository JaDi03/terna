import { hkdfSync } from "node:crypto";
import { Keypair, NotFoundError, Operation, rpc, TransactionBuilder, xdr, type Account, type Transaction } from "@stellar/stellar-sdk";
import { connect } from "@terna/client";
import type { Network } from "@terna/client/network";
import type { Call, Lane, Relay, RelayResult } from "./relay.ts";
import type { Sponsor } from "./sponsor.ts";

const XLM = 10_000_000n;
/** A movement in the private pool has cost up to 7 XLM of storage rent on Testnet. */
const MAX_FEE = 15n * XLM;
const MAX_FEE_PER_DAY: Record<Lane, bigint> = { start: 250n * XLM, follow: 250n * XLM, own: 50n * XLM };
const INCLUSION_FEE = "1000";
const DAY_MS = 24 * 3600 * 1000;
const VALID_SECS = 60;
/** Looks for a result, one per second, in rounds that together outlast the transaction. */
const LOOKS_PER_ROUND = 5;
const ROUNDS = VALID_SECS / LOOKS_PER_ROUND + 1;
const OPEN_ATTEMPTS = 3;

export type Chain = Pick<rpc.Server, "getAccount" | "prepareTransaction" | "sendTransaction" | "pollTransaction">;

interface Sent {
  result: RelayResult;
  /** Set while the call may still reach the ledger. */
  hash?: string;
}

/**
 * Sends calls that Terna's own account pays for, for when Channels has no budget left. They come from a
 * second account with 0 XLM, so they never use the sequence numbers that open company accounts.
 */
export class SponsorRelay implements Relay {
  readonly #network: Network;
  readonly #payer: Keypair;
  readonly #sender: Keypair;
  readonly #sponsor: Sponsor;
  readonly #chain: Chain;
  readonly #now: () => number;
  #day = -1;
  #spent: Record<Lane, bigint> = { start: 0n, follow: 0n, own: 0n };
  /** The ledger takes one call at a time from an account: each waits until the one before is final. */
  #last: Promise<unknown> = Promise.resolve();

  constructor(network: Network, payer: Keypair, sponsor: Sponsor, chain: Chain = connect(network), now = Date.now) {
    this.#network = network;
    this.#payer = payer;
    const seed = hkdfSync("sha256", payer.rawSecretKey(), "", "terna/relay-account/v1", 32);
    this.#sender = Keypair.fromRawEd25519Seed(Buffer.from(seed));
    this.#sponsor = sponsor;
    this.#chain = chain;
    this.#now = now;
  }

  submit(call: Call, lane: Lane): Promise<RelayResult> {
    const sending = this.#last.then(() => this.#send(call, lane));
    this.#last = sending.then(({ hash }) => (hash ? this.#final(hash) : undefined)).catch(() => undefined);
    return sending.then(({ result }) => result);
  }

  async #send({ func, auth }: Call, lane: Lane): Promise<Sent> {
    let transaction: Transaction;
    try {
      const source = await this.#source();
      const operation = Operation.invokeHostFunction({
        func: xdr.HostFunction.fromXdr(func, "base64"),
        auth: auth.map((entry) => xdr.SorobanAuthorizationEntry.fromXdr(entry, "base64")),
      });
      const draft = new TransactionBuilder(source, { fee: INCLUSION_FEE, networkPassphrase: this.#network.passphrase })
        .addOperation(operation)
        .setTimeout(VALID_SECS)
        .build();
      transaction = await this.#chain.prepareTransaction(draft);
    } catch (error) {
      console.error("sponsor relay:", error instanceof Error ? error.message.slice(0, 200) : "unknown error");
      return { result: { status: "refused" } };
    }
    // The simulation fills in what a call without signatures needs; Terna's account authorizes nothing
    const [prepared] = transaction.operations;
    if (prepared?.type !== "invokeHostFunction" || (prepared.auth?.length ?? 0) !== auth.length) {
      return { result: { status: "refused" } };
    }
    transaction.sign(this.#sender);
    const paid = TransactionBuilder.buildFeeBumpTransaction(this.#payer, INCLUSION_FEE, transaction, this.#network.passphrase);
    paid.sign(this.#payer);
    const fee = BigInt(paid.fee);
    if (!this.#afford(fee, lane)) {
      console.error(`sponsor relay: a fee of ${paid.fee} stroops is over the limit`);
      return { result: { status: "refused" } };
    }
    const hash = Buffer.from(paid.hash()).toString("hex");
    try {
      const { status } = await this.#chain.sendTransaction(paid);
      if (status === "PENDING" || status === "DUPLICATE") return { result: { status: "sent", hash }, hash };
      console.error(`sponsor relay: ${status}`);
      this.#spent[lane] -= fee;
      return { result: { status: "refused" } };
    } catch {
      return { result: { status: "unknown" }, hash };
    }
  }

  /** The account calls come from, opened the first time. */
  async #source(): Promise<Account> {
    const address = this.#sender.publicKey();
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#chain.getAccount(address);
      } catch (error) {
        const missing = error instanceof NotFoundError || (error instanceof Error && /not found/i.test(error.message));
        if (!missing || attempt > OPEN_ATTEMPTS) throw error;
      }
      const opening = await this.#sponsor.prepare(address, false);
      if (opening.status === "exists") continue;
      const transaction = TransactionBuilder.fromXdr(opening.transaction, this.#network.passphrase);
      await this.#sponsor.confirm(address, this.#sender.sign(transaction.hash()));
    }
  }

  /** Waits until the call is in a ledger or can no longer enter one. */
  async #final(hash: string): Promise<void> {
    for (let round = 0; round < ROUNDS; round++) {
      try {
        const { status } = await this.#chain.pollTransaction(hash, { attempts: LOOKS_PER_ROUND });
        if (status !== rpc.Api.GetTransactionStatus.NOT_FOUND) return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, LOOKS_PER_ROUND * 1000));
      }
    }
  }

  #afford(fee: bigint, lane: Lane): boolean {
    const day = Math.floor(this.#now() / DAY_MS);
    if (day !== this.#day) {
      this.#day = day;
      this.#spent = { start: 0n, follow: 0n, own: 0n };
    }
    if (fee > MAX_FEE || this.#spent[lane] + fee > MAX_FEE_PER_DAY[lane]) return false;
    this.#spent[lane] += fee;
    return true;
  }
}
