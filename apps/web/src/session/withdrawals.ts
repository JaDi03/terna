import type { WithdrawStage } from "@terna/client";

/** Where the money comes from: the private balance, or the deposit address as it is. */
export type WithdrawSource = "private" | "deposit-address";

/** A withdrawal of one company and how it goes. */
export interface Withdrawal {
  from: WithdrawSource;
  amount: bigint;
  recipient: string;
  /** Null once it ended. */
  stage: WithdrawStage | null;
  /** Null when only its result was found on chain. */
  transaction: string | null;
  error: unknown;
}

/** Withdrawals live here and not in their page, so leaving the page neither hides one nor lets it start twice. */
export class Withdrawals {
  readonly #byCompany = new Map<string, Withdrawal>();
  readonly #listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** The one under way, or the last one that ended. */
  of(company: string): Withdrawal | null {
    return this.#byCompany.get(company) ?? null;
  }

  /** Does nothing while another withdrawal of this company is under way. */
  async start(
    company: string,
    order: Pick<Withdrawal, "from" | "amount" | "recipient">,
    send: (onStage: (stage: WithdrawStage) => void) => Promise<string | null>,
  ): Promise<void> {
    if (this.of(company)?.stage) return;
    const { from, amount, recipient } = order;
    const show = (now: Pick<Withdrawal, "stage"> & Partial<Withdrawal>) => {
      this.#set(company, { from, amount, recipient, transaction: null, error: null, ...now });
    };
    show({ stage: "proving" });
    try {
      const transaction = await send((stage) => {
        show({ stage });
      });
      show({ stage: null, transaction });
    } catch (error) {
      show({ stage: null, error });
    }
  }

  /** Forgets one that ended. */
  clear(company: string): void {
    if (this.of(company)?.stage === null) this.#set(company, null);
  }

  #set(company: string, withdrawal: Withdrawal | null): void {
    if (withdrawal) this.#byCompany.set(company, withdrawal);
    else this.#byCompany.delete(company);
    for (const listener of this.#listeners) listener();
  }
}
