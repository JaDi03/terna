import { recoveryKeyOf } from "@terna/client";
import { beforeEach, expect, it, vi } from "vitest";
import type { Hands } from "../src/actions.ts";
import type { Fact } from "../src/progress.ts";
import type { Run } from "../src/run.ts";

const { did } = vi.hoisted(() => ({ did: [] as string[] }));

// The page is a stand-in: only what the tour asks of it, and in which order, is real
vi.mock("@terna/web/chain.ts", () => ({ network: {}, reader: { rfq: () => Promise.resolve({ winner: "bb" }) }, server: {} }));
vi.mock("../src/balance.ts", () => ({
  BALANCE_MS: 0,
  openPrivateBalance: () => {
    did.push("balance");
    return Promise.resolve({ state: "ready", balance: 5n });
  },
}));
vi.mock("../src/drive.ts", async (original) => ({
  ...(await original<typeof import("../src/drive.ts")>()),
  pause: () => Promise.resolve(),
  waitFor: () => Promise.resolve({ click: () => did.push("follow") }),
  show: () => did.push("show"),
  press: (label: RegExp) => {
    did.push(`press ${label.source}`);
    return Promise.resolve();
  },
}));
vi.stubGlobal("location", { pathname: "/rfqs/9", search: "" });
vi.stubGlobal("scrollTo", () => undefined);

const { open, perform, receipt } = await import("../src/actions.ts");

const key = await recoveryKeyOf(new Uint8Array(32).fill(7));
const run: Run = {
  token: "",
  companies: [
    { role: "buyer", name: "Buyer", id: "aa", recoveryKey: key },
    { role: "supplier", name: "Supplier", id: "bb", recoveryKey: key },
  ],
  since: 0,
  before: 0,
  rfq: { id: 9, closesAt: 0 },
  auto: true,
  tried: {},
  over: false,
};
const hands = {
  session: () => null,
  pool: () => ({ state: "failed" }),
  reopenPool: () => Promise.resolve(),
  start: () => Promise.resolve(),
  signOut: () => undefined,
  audit: () => undefined,
  go: () => undefined,
  say: () => undefined,
} as Hands;
const quoted: Fact[] = [{ kind: "quoted", supplier: "bb", transaction: "" }];

beforeEach(() => {
  did.length = 0;
});

it.each(["award", "pay", "deposits"] as const)("opens the private balance before the button of %s, so a failed one is opened again", async (step) => {
  await perform(step, hands, run, quoted);
  expect(did).toEqual(["balance", expect.stringContaining("press")]);
});

it("makes the winner's receipt on its own page, as the winner, and then opens the page that checks it", async () => {
  const start = vi.fn(() => Promise.resolve());
  await receipt({ ...hands, start }, run.companies, 9, () => did.push("open"));
  expect(start).toHaveBeenCalledWith(expect.anything(), "Supplier");
  expect(did).toEqual(["balance", "open", expect.stringContaining("Download payment receipt"), "follow", "show"]);
  await expect(receipt(hands, run.companies.slice(0, 1), 9, () => undefined)).rejects.toThrow();
});

it("leaves a page before it opens it again, also when only its question changes", async () => {
  const go = vi.fn();
  await open({ ...hands, go }, "/rfqs/9?again=1");
  await open({ ...hands, go }, "/verify?receipt=28");
  expect(go.mock.calls.flat()).toEqual(["/rfqs", "/rfqs/9?again=1", "/verify?receipt=28"]);
});
