import type { PoolState } from "@terna/web/session/pool.ts";
import { Stuck, waitFor } from "./drive.ts";

/** The first time in a browser, the balance has to read the pool's history. */
export const BALANCE_MS = 150_000;
const REOPEN_MS = 10_000;

const isBroken = ({ state }: PoolState) => state === "failed" || state === "in-use";

/** The private balance of whoever is signed in, once it is open. One that failed before is opened again first. */
export async function openPrivateBalance(pool: () => PoolState, reopen: () => Promise<void>): Promise<Extract<PoolState, { state: "ready" }>> {
  if (isBroken(pool())) {
    await reopen();
    await waitFor(() => !isBroken(pool()), REOPEN_MS);
  }
  return waitFor(() => {
    const now = pool();
    if (isBroken(now)) throw new Stuck();
    return now.state === "ready" && now;
  }, BALANCE_MS);
}
