import type { Loan } from "./api.ts";
import type { Tried } from "./flow.ts";

/** A tour under way. It lasts through reloads of its tab, like the session of its companies. */
export interface Run extends Loan {
  /** When it began: nothing of it can be older on the contract. */
  since: number;
  /** How many RFQs there were before its own, to tell its own apart. */
  before: number | null;
  rfq: { id: number; closesAt: number } | null;
  /** Goes from step to step on its own. */
  auto: boolean;
  /** The attempts to cheat already made on its RFQ. */
  tried: Tried;
  /** Its companies were given back: what is left is looking. */
  over: boolean;
}

const KEY = "terna-demo/run";

export function savedRun(): Run | null {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Run | null;
  } catch {
    return null;
  }
}

/** Whether a tour found after a reload has to ask before it goes on. Step by step, every step asks already. */
export const stopsAtReload = (run: Run | null): boolean => run !== null && run.auto && !run.over;

/** Whether `company` is still signed in with keys the tour already gave back: a reload cut its last step. */
export const isStray = (run: Run | null, company: string | null): boolean =>
  run !== null && run.over && run.companies.some(({ id }) => id === company);

export function saveRun(run: Run | null): void {
  if (run) sessionStorage.setItem(KEY, JSON.stringify(run));
  else sessionStorage.removeItem(KEY);
}
