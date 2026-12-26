import { PoolError } from "@terna/client";
import type { PoolState } from "../session/pool.ts";
import type { OpenPool } from "./pool.ts";

export interface PoolSteps {
  open: () => Promise<OpenPool>;
  /** Adds the payments whose notice did not arrive. */
  collect: (wallet: OpenPool) => Promise<void>;
  /** Joins the notes that are left over. */
  tidy: (wallet: OpenPool) => Promise<void>;
  show: (state: PoolState) => void;
}

/** A company's private balance from sign-in to sign-out. Once stopped it shows nothing more. */
export class PoolSession {
  readonly #steps: PoolSteps;
  #wallet: OpenPool | null = null;
  #stopped = false;

  constructor(steps: PoolSteps) {
    this.#steps = steps;
  }

  async start(): Promise<void> {
    if (this.#over()) return;
    this.#steps.show({ state: "opening" });
    let wallet: OpenPool | null = null;
    try {
      wallet = await this.#steps.open();
      if (!this.#over()) await wallet.sync();
      const balance = this.#over() ? 0n : await wallet.balance();
      if (this.#over()) {
        await wallet.close();
        return;
      }
      this.#wallet = wallet;
      this.#steps.show({ state: "ready", wallet, balance });
    } catch (error) {
      // Whatever happens here, the person has to see that it failed
      await wallet?.close().catch(() => undefined);
      this.#fail(error);
      return;
    }
    await this.#try("payments", () => this.#steps.collect(wallet));
    await this.#try("balance", () => this.#read(wallet));
    // Takes seconds the first time: done now, so the first deposit does not wait for it
    await this.#try("proofs", () => wallet.prepare());
    await this.#tidy(wallet);
  }

  /** Reads the balance again. False when there is none open. */
  async refresh(): Promise<boolean> {
    const wallet = this.#wallet;
    if (!wallet) return false;
    await wallet.sync();
    await this.#read(wallet);
    // The person does not wait for it
    void this.#tidy(wallet);
    return true;
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    const wallet = this.#wallet;
    this.#wallet = null;
    await wallet?.close();
  }

  #tidy(wallet: OpenPool): Promise<void> {
    return this.#try("notes", () => this.#steps.tidy(wallet));
  }

  /** Asked after every wait: the company may have signed out meanwhile. */
  #over(): boolean {
    return this.#stopped;
  }

  async #read(wallet: OpenPool): Promise<void> {
    const balance = await wallet.balance();
    if (!this.#over()) this.#steps.show({ state: "ready", wallet, balance });
  }

  /** The balance is already on screen: one of these failing leaves it there and lets the rest run. */
  async #try(step: string, run: () => Promise<void>): Promise<void> {
    if (this.#over()) return;
    try {
      await run();
    } catch (error) {
      if (!this.#over()) console.error(`private balance, ${step}:`, error);
    }
  }

  #fail(error: unknown): void {
    if (this.#over()) return;
    console.error("private balance:", error);
    this.#steps.show({ state: error instanceof PoolError && error.problem === "in-use" ? "in-use" : "failed" });
  }
}
