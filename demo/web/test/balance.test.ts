import type { PoolState } from "@terna/web/session/pool.ts";
import { expect, it, vi } from "vitest";
import { openPrivateBalance } from "../src/balance.ts";
import { Stuck } from "../src/drive.ts";

vi.stubGlobal("document", { querySelectorAll: () => [] });
const ready = { state: "ready", balance: 5n } as unknown as PoolState;

it("opens again a balance that failed, instead of failing on every try", async () => {
  let pool: PoolState = { state: "opening" };
  const reopen = vi.fn(() => {
    pool = { state: "opening" };
    setTimeout(() => (pool = ready), 50);
    return Promise.resolve();
  });
  setTimeout(() => (pool = { state: "failed" }), 50);
  await expect(openPrivateBalance(() => pool, reopen)).rejects.toThrow(Stuck);
  expect(reopen).not.toHaveBeenCalled();
  expect(await openPrivateBalance(() => pool, reopen)).toBe(ready);
  expect(reopen).toHaveBeenCalledOnce();
});
