import { Address, nativeToScVal, scValToNative, StrKey, xdr } from "@stellar/stellar-sdk";
import { LATE_LEDGERS, type CallStage, type ContractCaller } from "./contract-call.ts";
import { eventsSince } from "./events.ts";
import { companyId, type CompanyKeys } from "./keys.ts";
import type { Network } from "./network.ts";
import { askTwo, nodesOf } from "./nodes.ts";
import { callPool, joinNotes, notesToSpend, usdcBalance, type PoolWallet, type SpendingProof } from "./private-pool.ts";
import { connect } from "./rpc-server.ts";
import type { TernaServer } from "./server.ts";

export type WithdrawStage = "proving" | CallStage;

export type WithdrawProblem = "bad-address" | "cannot-receive" | "own-address" | "refused" | "unconfirmed";

export class WithdrawError extends Error {
  readonly problem: WithdrawProblem;

  constructor(problem: WithdrawProblem) {
    super(`withdraw: ${problem}`);
    this.problem = problem;
  }
}

/** What would let anyone connect a withdrawal, which is public, with the company. */
export type WithdrawRisk = "own-account" | "same-amount";

/** The pool changes while a proof is made; a second proof on fresh state settles it. */
const PROOF_ATTEMPTS = 2;

const isSpent = (spent: SpendingProof["spent"]): Promise<boolean> =>
  spent().catch(() => {
    throw new WithdrawError("unconfirmed");
  });

/** More transfers than one company sends to the same account in a few minutes. */
const MOST_TRANSFERS = 50;

/** A transfer from the deposit address that was sent, while its end is not known. */
interface Sent {
  recipient: string;
  amount: string;
  /** When it was signed, in milliseconds. */
  at: number;
  /** Last ledger closed before it was signed. */
  after: number;
  /** Last ledger that takes it. */
  validUntil: number;
}

/** Where a device keeps what it sent, for every tab and after a reload: `localStorage` in a browser. */
export type SentStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const SENT = "terna/sent/";
/** The network remembers transfers for about 7 days; a day less leaves room. */
const SENT_LASTS_MS = 6 * 24 * 3600 * 1000;
const LOOK_MS = 3000;
/** Longer than a signature lasts: a network silent for this long is not going to say. */
const GIVE_UP_MS = 4 * 60_000;

/** Takes a company's money to any Stellar account that accepts USDC, from its private balance or from its deposit address. */
export class Withdrawer {
  readonly #network: Network;
  readonly #server: TernaServer;
  readonly #caller: ContractCaller;
  /** Withdrawals sent whose end nobody could tell, by who asked for what. */
  readonly #unconfirmed = new Map<string, SpendingProof["spent"]>();
  readonly #store: () => SentStore;

  constructor(network: Network, server: TernaServer, caller: ContractCaller, store: () => SentStore) {
    this.#network = network;
    this.#server = server;
    this.#caller = caller;
    this.#store = store;
  }

  /** Checks that `recipient` can get the money, and says what would give the company away. */
  async review(keys: CompanyKeys, wallet: PoolWallet, recipient: string, amount: bigint): Promise<WithdrawRisk[]> {
    await this.#mustReceive(recipient);
    const risks: WithdrawRisk[] = [];
    if (recipient === keys.account.publicKey()) risks.push("own-account");
    if ((await wallet.notes()).some((note) => note.amount === amount)) risks.push("same-amount");
    return risks;
  }

  /** Checks that `recipient` can get money straight from the deposit address. */
  async reviewSend(keys: CompanyKeys, recipient: string): Promise<void> {
    if (recipient === keys.account.publicKey()) throw new WithdrawError("own-address");
    await this.#mustReceive(recipient);
  }

  async #mustReceive(recipient: string): Promise<void> {
    if (!StrKey.isValidEd25519PublicKey(recipient)) throw new WithdrawError("bad-address");
    // Also leaves out the issuer, which would destroy what it receives
    if ((await usdcBalance(this.#caller, this.#network, recipient)) === null) throw new WithdrawError("cannot-receive");
  }

  /**
   * Sends `amount` straight from the deposit address, in sight of everyone, without going through the private balance.
   * Nothing on Stellar stops the same transfer from going in twice, so it is written down before it is sent, and no
   * other one leaves this device until its end is known.
   */
  async send(keys: CompanyKeys, recipient: string, amount: bigint, onStage: (stage: WithdrawStage) => void): Promise<string> {
    const from = keys.account.publicKey();
    const earlier = this.#sent(from);
    if (earlier) {
      onStage("confirming");
      const transaction = await this.#settle(from, earlier);
      if (transaction && earlier.recipient === recipient && BigInt(earlier.amount) === amount) return transaction;
    }

    onStage("proving");
    await this.reviewSend(keys, recipient);
    const at = Date.now();
    const after = (await this.#caller.rpc.getLatestLedger()).sequence;
    const args = [Address.fromString(from).toScVal(), Address.fromString(recipient).toScVal(), nativeToScVal(amount, { type: "i128" })];
    const written: Sent[] = [];
    let isOut = false;
    const result = await this.#caller
      .call(
        this.#network.usdcContract,
        "transfer",
        args,
        keys.account,
        (stage) => {
          isOut ||= stage === "confirming";
          onStage(stage);
        },
        (validUntil) => {
          const sent: Sent = { recipient, amount: amount.toString(), at, after, validUntil };
          this.#store().setItem(SENT + from, JSON.stringify(sent));
          written.push(sent);
        },
      )
      .finally(() => {
        // The server did not take it, so it never left
        if (!isOut) for (const sent of written) this.#forget(from, sent);
      });
    const [sent] = written;
    if (result.status === "confirmed") {
      if (sent) this.#forget(from, sent);
      return result.transaction;
    }
    // One that failed on the ledger stays written down: its signature is public and works until it runs out
    if (result.status === "refused") throw new WithdrawError("refused");
    if (result.status === "unknown" || !sent) throw new WithdrawError("unconfirmed");
    // It cannot go in any more, but it may have before anyone saw it
    const transaction = await this.#settle(from, sent);
    if (transaction) return transaction;
    throw new WithdrawError("refused");
  }

  /** What this device sent from the deposit address without knowing yet how it ended, or null. */
  pendingSend(keys: CompanyKeys): { recipient: string; amount: bigint } | null {
    const sent = this.#sent(keys.account.publicKey());
    return sent && { recipient: sent.recipient, amount: BigInt(sent.amount) };
  }

  /** Waits for the end of `pendingSend` and returns its transaction. It sends nothing. */
  async finishSend(keys: CompanyKeys, onStage: (stage: WithdrawStage) => void): Promise<string | null> {
    onStage("confirming");
    const from = keys.account.publicKey();
    const sent = this.#sent(from);
    if (!sent) return null;
    const giveUp = Date.now() + GIVE_UP_MS;
    for (;;) {
      try {
        const transaction = await this.#settle(from, sent);
        if (transaction) return transaction;
        break;
      } catch (error) {
        if (Date.now() > giveUp) throw error;
        await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
      }
    }
    throw new WithdrawError("refused");
  }

  #sent(from: string): Sent | null {
    const sent = JSON.parse(this.#store().getItem(SENT + from) ?? "null") as Sent | null;
    return sent && Date.now() - sent.at < SENT_LASTS_MS ? sent : null;
  }

  /** Another tab may have sent a newer one since: that one stays. */
  #forget(from: string, sent: Sent): void {
    if (this.#store().getItem(SENT + from) === JSON.stringify(sent)) this.#store().removeItem(SENT + from);
  }

  /**
   * The transaction of a transfer once two nodes say the same, or null when it did not go in and no longer can.
   * While it still can, or they do not agree, it is unconfirmed.
   */
  async #settle(from: string, sent: Sent): Promise<string | null> {
    const { usdc, usdcContract } = this.#network;
    const topic = [
      xdr.ScVal.scvSymbol("transfer"),
      Address.fromString(from).toScVal(),
      Address.fromString(sent.recipient).toScVal(),
      xdr.ScVal.scvString(`${usdc.code}:${usdc.issuer}`),
    ];
    const [one, two] = await askTwo(nodesOf(this.#network), async (node) => {
      // Asked first, so the transfers read next reach at least this ledger
      const { sequence } = await connect(node).getLatestLedger();
      const events = await eventsSince(node, usdcContract, [topic], new Date(sent.at), MOST_TRANSFERS);
      const found = events.find(({ ledger, value }) => ledger > sent.after && scValToNative(value) === BigInt(sent.amount));
      return { transaction: found?.txHash ?? null, isOver: sequence > sent.validUntil + LATE_LEDGERS };
    }).catch(() => {
      throw new WithdrawError("unconfirmed");
    });
    const isKnown = one.transaction !== null || (one.isOver && two.isOver);
    if (one.transaction !== two.transaction || !isKnown) throw new WithdrawError("unconfirmed");
    this.#forget(from, sent);
    return one.transaction;
  }

  /**
   * Sends `amount` to `recipient`. Returns its transaction, or null if only its notes were found spent.
   * Asked again after an unconfirmed try, it looks at that one first, so the money does not leave twice.
   */
  withdraw(
    keys: CompanyKeys,
    wallet: PoolWallet,
    recipient: string,
    amount: bigint,
    onStage: (stage: WithdrawStage) => void,
  ): Promise<string | null> {
    return wallet.alone(() => this.#withdraw(keys, wallet, recipient, amount, onStage));
  }

  async #withdraw(
    keys: CompanyKeys,
    wallet: PoolWallet,
    recipient: string,
    amount: bigint,
    onStage: (stage: WithdrawStage) => void,
  ): Promise<string | null> {
    const asked = `${companyId(keys)}|${recipient}|${amount.toString()}`;
    const earlier = this.#unconfirmed.get(asked);
    if (earlier) {
      onStage("confirming");
      const left = await isSpent(earlier);
      this.#unconfirmed.delete(asked);
      if (left) return null;
    }

    onStage("proving");
    await this.review(keys, wallet, recipient, amount);
    await joinNotes(this.#caller, this.#network, this.#server, keys, wallet, amount);
    // Named after a note it spends, so no two withdrawals share an account
    const first = notesToSpend(await wallet.notes(), amount)[0];
    if (!first) throw new WithdrawError("refused");
    const account = await keys.throwawayAccount("withdraw", first.id);
    await this.#server.openAccount(keys, account);

    for (let attempt = 1; ; attempt++) {
      onStage("proving");
      const proof = await wallet.proveSpend(recipient, amount);
      const result = await callPool(this.#caller, this.#network, account, proof, onStage);
      if (result.status === "confirmed") return result.transaction;
      this.#unconfirmed.set(asked, proof.spent);
      const left = await isSpent(proof.spent);
      if (!left && result.status === "unknown") throw new WithdrawError("unconfirmed");
      this.#unconfirmed.delete(asked);
      if (left) return null;
      if (attempt === PROOF_ATTEMPTS) throw new WithdrawError("refused");
    }
  }
}
