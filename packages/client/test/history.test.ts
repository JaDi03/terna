import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";
import { beforeEach, expect, it, vi } from "vitest";
import * as events from "../src/events.ts";
import { fromHex } from "../src/hex.ts";
import { History, rfqHistory } from "../src/history.ts";

const CONTRACT = "contract";
const network = { rpcUrl: "http://node", archiveUrl: "http://copy", rfqContract: CONTRACT, poolContract: "pool" };
const about = nativeToScVal(8n, { type: "u64" });
const day = (n: number) => new Date(Date.UTC(2026, 0, n));
type Event = Awaited<ReturnType<typeof events.eventsSince>>[number];

const id = (n: number) => `${String(n).padStart(19, "0")}-0000000000`;
const topicsOf = (name: string, supplier?: string) => [
  xdr.ScVal.scvSymbol(name),
  about,
  ...(supplier ? [nativeToScVal(Buffer.from(fromHex(supplier)))] : []),
];
/** An event of day `n`, as the network tells it. */
const live = (n: number, name: string) =>
  ({ id: id(n), ledger: n, ledgerClosedAt: day(n).toISOString(), txHash: `live-${String(n)}`, topic: topicsOf(name), value: xdr.ScVal.scvVoid() }) as Event;
/** The same event, as Terna's server tells it. */
const kept = (n: number, name: string, supplier?: string) => ({
  id: id(n),
  ledger: n,
  closedAt: day(n).toISOString(),
  transaction: `copy-${String(n)}`,
  topics: topicsOf(name, supplier).map((part) => part.toXdr("base64")),
  value: xdr.ScVal.scvVoid().toXdr("base64"),
});

const first = vi.spyOn(events, "firstEvent");
const since = vi.spyOn(events, "eventsSince");
const recent = vi.spyOn(events, "eventsAbout");
const remembers = vi.spyOn(events, "remembersSince");
const start = vi.spyOn(events, "memoryStart");
const ask = vi.spyOn(globalThis, "fetch");
/** What the server answers, one page per call. The network remembers from day 15. */
const copy = (...pages: { of?: string; since?: Date | null; until?: number; events: ReturnType<typeof kept>[] }[]) => {
  for (const { of: contract = CONTRACT, since: from = day(1), until = 20, events: page } of pages) {
    ask.mockResolvedValueOnce(Response.json({ contract, since: from, until, events: page }));
  }
};
const decided = (history: History, from = day(1)) => history.once(CONTRACT, "rfq_awarded", about, from);
const CHANGES = ["supplier_added", "supplier_removed"];

beforeEach(() => {
  vi.resetAllMocks();
  ask.mockRejectedValue(new TypeError("no copy was expected"));
  first.mockResolvedValue(null);
  since.mockResolvedValue([]);
  recent.mockResolvedValue([]);
  remembers.mockResolvedValue(false);
  start.mockResolvedValue(15);
});

it("asks the copy only for what the network has forgotten, and says when it did", async () => {
  const history = new History(network);
  first.mockResolvedValueOnce(live(5, "rfq_awarded"));
  expect((await decided(history))?.txHash).toBe("live-5");
  remembers.mockResolvedValueOnce(true);
  expect(await decided(history)).toBeNull();
  remembers.mockResolvedValueOnce(true);
  expect(await history.knows(CONTRACT, about, day(1))).toBe(true);
  expect(ask).not.toHaveBeenCalled();
  expect(history.copied).toBe(false);

  copy({ events: [kept(2, "rfq_awarded"), kept(4, "rfq_paid"), kept(5, "rfq_awarded"), kept(6, "rfq_awarded")] });
  expect((await decided(history, day(3)))?.txHash).toBe("copy-5");
  expect(history.copied).toBe(true);
  const [url] = ask.mock.calls[0] ?? [];
  expect(new URL(url as string).searchParams.get("about")).toBe(about.toXdr("base64"));
});

it("believes only the network about the days it remembers", async () => {
  const history = new History(network);
  copy({ events: [kept(15, "rfq_awarded")] }, { events: [kept(14, "supplier_removed"), kept(16, "supplier_added")] });
  expect(await decided(history)).toBeNull();
  expect(history.copied).toBe(false);
  expect((await history.all(CONTRACT, CHANGES, about, day(1), 10)).map(({ txHash }) => txHash)).toEqual(["copy-14"]);
});

it("does without a copy when none is set, or when the server has the one of another contract", async () => {
  const alone = new History({ rpcUrl: network.rpcUrl, rfqContract: CONTRACT, poolContract: "pool" });
  expect(await decided(alone)).toBeNull();
  expect(await alone.knows(CONTRACT, about, day(1))).toBe(false);
  expect(ask).not.toHaveBeenCalled();

  const history = new History(network);
  ask.mockResolvedValueOnce(new Response("", { status: 404 }));
  expect(await decided(history)).toBeNull();
  copy({ of: "another", events: [kept(5, "rfq_awarded")] }, { of: "another", events: [] });
  expect(await decided(history)).toBeNull();
  expect(await history.knows(CONTRACT, about, day(1))).toBe(false);
  expect(history.copied).toBe(false);
});

it("fails when the copy does not answer, instead of saying that nothing happened", async () => {
  ask.mockResolvedValue(new Response("", { status: 502 }));
  const history = new History(network);
  await expect(decided(history)).rejects.toThrow("copy");
  await expect(history.all(CONTRACT, CHANGES, about, day(1), 10)).rejects.toThrow("copy");
  await expect(history.knows(CONTRACT, about, day(1))).rejects.toThrow("copy");
});

it("leaves out what the copy says about something else", async () => {
  const other = [xdr.ScVal.scvSymbol("rfq_awarded"), nativeToScVal(9n, { type: "u64" })].map((part) => part.toXdr("base64"));
  copy({ events: [{ ...kept(2, "rfq_awarded"), topics: other }, kept(3, "rfq_awarded")] });
  expect((await decided(new History(network)))?.txHash).toBe("copy-3");
});

it("joins both, in order", async () => {
  since.mockResolvedValue([live(16, "supplier_added"), live(17, "supplier_removed")]);
  copy({ events: [kept(4, "supplier_removed"), kept(5, "supplier_added")] });
  const all = await new History(network).all(CONTRACT, CHANGES, about, day(1), 10);
  expect(all.map(({ txHash }) => txHash)).toEqual(["copy-4", "copy-5", "live-16", "live-17"]);
});

it("takes nothing for the last change from a copy with a gap", async () => {
  since.mockResolvedValue([live(16, "supplier_removed")]);
  copy({ until: 13, events: [kept(5, "supplier_added")] });
  const history = new History(network);
  expect((await history.all(CONTRACT, CHANGES, about, day(1), 10)).map(({ txHash }) => txHash)).toEqual(["live-16"]);
  expect(history.copied).toBe(false);
});

it("reads every page of the copy", async () => {
  copy({ events: Array.from({ length: 500 }, () => kept(3, "rfq_paid")) }, { events: [kept(7, "rfq_awarded")] });
  expect((await decided(new History(network)))?.txHash).toBe("copy-7");
  expect(new URL(ask.mock.calls[1]?.[0] as string).searchParams.get("after")).toBe(id(3));
});

it("trusts that something did not happen only when no ledger is missing", async () => {
  const knows = async (from: Date | null, until: number) => {
    const history = new History(network);
    copy({ since: from, until, events: [] });
    const answer = await history.knows(CONTRACT, about, day(3));
    // Relying on the silence of the copy is relying on the copy
    expect(history.copied).toBe(answer);
    return answer;
  };
  expect(await knows(day(2), 20)).toBe(true);
  expect(await knows(day(2), 14)).toBe(true);
  expect(await knows(day(4), 20)).toBe(false);
  expect(await knows(null, 20)).toBe(false);
  // The copy stopped, and the network has forgotten what came next
  expect(await knows(day(2), 13)).toBe(false);
});

const supplier = "aa".repeat(32);
const told = async () => {
  const { steps, ...rest } = await rfqHistory(network, 8);
  return { ...rest, steps: steps.map(({ kind, transaction }) => [kind, transaction]) };
};

it("tells a recent RFQ from the network alone, whatever the copy would say", async () => {
  recent.mockResolvedValue([live(16, "rfq_created"), live(17, "something_new"), live(18, "rfq_paid")]);
  expect(await told()).toEqual({ complete: true, copied: false, steps: [["created", "live-16"], ["paid", "live-18"]] });
  expect(ask).not.toHaveBeenCalled();
});

it("tells an older one with the copy, and says so", async () => {
  recent.mockResolvedValue([live(16, "rfq_awarded")]);
  copy({ events: [kept(2, "rfq_created"), kept(3, "bid_submitted", supplier), kept(16, "rfq_awarded"), kept(17, "rfq_paid")] });
  const { steps } = await rfqHistory(network, 8);
  expect(steps[1]?.supplier).toBe(supplier);
  copy({ events: [kept(2, "rfq_created"), kept(3, "bid_submitted", supplier), kept(16, "rfq_awarded"), kept(17, "rfq_paid")] });
  expect(await told()).toEqual({ complete: true, copied: true, steps: [["created", "copy-2"], ["quoted", "copy-3"], ["awarded", "live-16"]] });
});

it("says when steps can be missing", async () => {
  recent.mockResolvedValue([live(16, "rfq_paid")]);
  copy({ since: day(4), events: [kept(5, "rfq_awarded")] }, { until: 13, events: [kept(2, "rfq_created")] });
  ask.mockResolvedValueOnce(Response.json({ contract: CONTRACT, since: null, until: null, events: [] }));
  for (const steps of [["awarded", "paid"], ["created", "paid"], ["paid"]]) {
    const { complete, steps: found } = await told();
    expect([complete, found.map(([kind]) => kind)]).toEqual([false, steps]);
  }
});

it("fails when the network or a copy it needs is down, instead of telling half of it", async () => {
  recent.mockResolvedValue([live(16, "rfq_paid")]);
  ask.mockResolvedValueOnce(new Response("", { status: 502 }));
  await expect(rfqHistory(network, 8)).rejects.toThrow("copy");
  recent.mockRejectedValueOnce(new TypeError("down"));
  await expect(rfqHistory(network, 8)).rejects.toThrow("down");
});
