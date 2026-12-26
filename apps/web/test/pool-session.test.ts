import { PoolError } from "@terna/client";
import { beforeEach, expect, it, vi } from "vitest";
import type { OpenPool } from "../src/pool/pool.ts";
import { PoolSession, type PoolSteps } from "../src/pool/pool-session.ts";
import type { PoolState } from "../src/session/pool.ts";

// Stand-ins: no browser database nor network in these tests
let shown: PoolState[];
let total: bigint;
const sync = vi.fn<OpenPool["sync"]>();
const prepare = vi.fn<OpenPool["prepare"]>();
const close = vi.fn<OpenPool["close"]>();
const wallet = { sync, prepare, close, balance: () => Promise.resolve(total) } as unknown as OpenPool;
const collect = vi.fn<PoolSteps["collect"]>();
const tidy = vi.fn<PoolSteps["tidy"]>();
const session = (open: PoolSteps["open"] = () => Promise.resolve(wallet)) =>
  new PoolSession({ open, collect, tidy, show: (state) => shown.push(state) });
const states = () => shown.map((pool) => (pool.state === "ready" ? pool.balance : pool.state));

beforeEach(() => {
  shown = [];
  total = 5n;
  for (const step of [sync, prepare, close, collect, tidy]) step.mockReset().mockResolvedValue();
  vi.spyOn(console, "error").mockReturnValue();
});

it("shows the balance at once, and again with the payments it found", async () => {
  collect.mockImplementation(() => {
    total = 7n;
    return Promise.resolve();
  });
  await session().start();
  expect(states()).toEqual(["opening", 5n, 7n]);
  expect(prepare).toHaveBeenCalledOnce();
});

it("shows nothing and closes when the company signs out while it opens or syncs", async () => {
  const opening = session(async () => {
    await opening.stop();
    return wallet;
  });
  await opening.start();
  const syncing = session();
  sync.mockImplementation(() => syncing.stop());
  await syncing.start();
  expect(states()).toEqual(["opening", "opening"]);
  expect(close).toHaveBeenCalledTimes(2);
});

it("does not show the balance of a company that signed out while payments were looked for", async () => {
  const current = session();
  collect.mockImplementation(() => current.stop());
  await current.start();
  expect(states()).toEqual(["opening", 5n]);
  expect(close).toHaveBeenCalledOnce();
  expect(prepare).not.toHaveBeenCalled();
});

it("keeps the balance and gets proofs ready when looking for payments fails", async () => {
  collect.mockRejectedValue(new Error("the network is down"));
  await session().start();
  expect(states()).toEqual(["opening", 5n, 5n]);
  expect(prepare).toHaveBeenCalledOnce();
});

it("joins the notes left over after opening and after each movement, and a failure there hides nothing", async () => {
  tidy.mockRejectedValue(new Error("the network is down"));
  const current = session();
  await current.start();
  expect(tidy).toHaveBeenCalledTimes(1);
  expect(await current.refresh()).toBe(true);
  expect(tidy).toHaveBeenCalledTimes(2);
  expect(states()).toEqual(["opening", 5n, 5n, 5n]);
});

it("says why it could not open, and has nothing to refresh", async () => {
  const other = session(() => Promise.reject(new PoolError("in-use")));
  await other.start();
  sync.mockRejectedValue(new Error("the network is down"));
  await session().start();
  expect(states()).toEqual(["opening", "in-use", "opening", "failed"]);
  expect(close).toHaveBeenCalledOnce();
  expect(await other.refresh()).toBe(false);
});
