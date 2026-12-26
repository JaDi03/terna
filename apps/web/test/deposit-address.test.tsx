import { companyId, deriveCompanyKeys } from "@terna/client";
import type * as React from "react";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { Company } from "../src/pages/Company.tsx";
import { Wallet } from "../src/pages/Wallet.tsx";
import { PoolContext, type PoolState } from "../src/session/pool.ts";
import { markRecoverySaved } from "../src/session/recovery.ts";
import { SessionContext } from "../src/session/session.ts";
import type { Load } from "../src/ui/useLoad.ts";

// The pages as they are, with each state of the account and of the private balance
let loaded: Load<unknown>;
vi.mock("../src/ui/useLoad.ts", () => ({ useLoad: () => [loaded, () => undefined] }));
vi.mock("react", async (original) => ({
  ...(await original<typeof React>()),
  useSyncExternalStore: (_: unknown, read: () => unknown) => read(),
}));

const keys = await deriveCompanyKeys(new Uint8Array(32).fill(7));
const address = keys.account.publicKey();
const RECOVERY_KEY = "the recovery key";
const ACCOUNTS: Load<bigint | null>[] = [
  { state: "loading" },
  { state: "failed" },
  { state: "ready", value: null },
  { state: "ready", value: 0n },
  { state: "ready", value: 90_000_000n },
];
const POOLS = [{ state: "opening" }, { state: "in-use" }, { state: "failed" }, { state: "ready", balance: 5n, wallet: {} }] as PoolState[];

const show = (page: ReactElement, pool: PoolState) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <SessionContext value={{ session: keys, recoveryKey: RECOVERY_KEY, name: null, rename: () => undefined, start: () => Promise.resolve(), end: () => undefined }}>
        <PoolContext value={{ pool, refresh: () => Promise.resolve() }}>{page}</PoolContext>
      </SessionContext>
    </MemoryRouter>,
  );

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  });
});

it.each(ACCOUNTS)("hides the deposit address until the recovery key is saved, with the account $state", (account) => {
  loaded = account;
  for (const pool of POOLS) {
    const page = show(<Wallet />, pool);
    expect(page).toContain("Save your recovery key");
    expect(page).not.toContain(address);
    expect(page).not.toContain(RECOVERY_KEY);
  }
});

it("shows it once the key is saved", () => {
  markRecoverySaved(companyId(keys));
  loaded = { state: "ready", value: 0n };
  for (const pool of POOLS) expect(show(<Wallet />, pool)).toContain(address);
});

it("never shows it with the company's ID", () => {
  loaded = { state: "ready", value: { approved: false, approvedName: null, askedName: null } };
  const page = show(<Company />, { state: "opening" });
  expect(page).toContain(companyId(keys));
  expect(page).not.toContain(address);
});
