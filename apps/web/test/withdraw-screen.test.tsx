import { deriveCompanyKeys } from "@terna/client";
import type * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Withdraw } from "../src/pages/Withdraw.tsx";
import type { PoolState } from "../src/session/pool.ts";
import type { Load } from "../src/ui/useLoad.ts";

vi.mock("react", async (original) => ({
  ...(await original<typeof React>()),
  useSyncExternalStore: (_: unknown, read: () => unknown) => read(),
}));

const keys = await deriveCompanyKeys(new Uint8Array(32).fill(7));
const show = (pool: object, account: Load<bigint | null>) =>
  renderToStaticMarkup(<Withdraw keys={keys} pool={pool as PoolState} account={account} onDone={() => Promise.resolve()} />);
const holds = (balance: bigint) => ({ state: "ready", balance, wallet: {} });
const at = (value: bigint | null): Load<bigint | null> => ({ state: "ready", value });
const FORM = "Review withdrawal";

it("says what it is for while there is nothing to take out", () => {
  for (const account of [at(null), at(0n)]) {
    const page = show(holds(0n), account);
    expect(page).toContain("any Stellar address that accepts USDC");
    expect(page).not.toContain(FORM);
  }
});

it("takes the money from where there is some, and asks only when there is in both places", () => {
  const fromPrivate = show(holds(120_000_000n), at(0n));
  expect(fromPrivate).toContain("not that it comes from your company");
  const fromDeposit = show(holds(0n), at(5_000_000n));
  expect(fromDeposit).toContain("your deposit address and the address that receives it");
  for (const page of [fromPrivate, fromDeposit]) {
    expect(page).toContain(FORM);
    expect(page).not.toContain('type="radio"');
  }
  const both = show(holds(120_000_000n), at(5_000_000n));
  expect(both).toContain("Private balance: 12.00 USDC");
  expect(both).toContain("Deposit address: 0.50 USDC");
  expect(both).toContain("not that it comes from your company");
});

it("lets money out of one place while the other cannot be read", () => {
  expect(show({ state: "failed" }, at(5_000_000n))).toContain(FORM);
  expect(show({ state: "in-use" }, at(5_000_000n))).toContain(FORM);
  expect(show(holds(5_000_000n), { state: "failed" })).toContain(FORM);
});

it("waits for both before it offers the form", () => {
  expect(show({ state: "opening" }, at(5_000_000n))).not.toContain(FORM);
  expect(show(holds(5_000_000n), { state: "loading" })).not.toContain(FORM);
});
