import { StrKey } from "@stellar/stellar-sdk";
import type { CallStage, ContractCaller } from "./contract-call.ts";
import { companyId, type CompanyKeys } from "./keys.ts";
import type { Network } from "./network.ts";
import { callPool, joinNotes, notesToSpend, usdcBalance, type PoolWallet, type SpendingProof } from "./private-pool.ts";
import type { TernaServer } from "./server.ts";

export type WithdrawStage = "proving" | CallStage;

export type WithdrawProblem = "bad-address" | "cannot-receive" | "refused" | "unconfirmed";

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

/** Takes money out of a company's private balance to any Stellar account that accepts USDC. */
export class Withdrawer {
  readonly #network: Network;
  readonly #server: TernaServer;
  readonly #caller: ContractCaller;
  /** Withdrawals sent whose end nobody could tell, by who asked for what. */
  readonly #unconfirmed = new Map<string, SpendingProof["spent"]>();

  constructor(network: Network, server: TernaServer, caller: ContractCaller) {
    this.#network = network;
    this.#server = server;
    this.#caller = caller;
  }

  /** Checks that `recipient` can get the money, and says what would give the company away. */
  async review(keys: CompanyKeys, wallet: PoolWallet, recipient: string, amount: bigint): Promise<WithdrawRisk[]> {
    if (!StrKey.isValidEd25519PublicKey(recipient)) throw new WithdrawError("bad-address");
    // Also leaves out the issuer, which would destroy what it receives
    if ((await usdcBalance(this.#caller, this.#network, recipient)) === null) throw new WithdrawError("cannot-receive");
    const risks: WithdrawRisk[] = [];
    if (recipient === keys.account.publicKey()) risks.push("own-account");
    if ((await wallet.notes()).some((note) => note.amount === amount)) risks.push("same-amount");
    return risks;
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
