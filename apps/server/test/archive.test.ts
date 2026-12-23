import { xdr } from "@stellar/stellar-sdk";
import { beforeEach, expect, it, vi } from "vitest";
import { EventArchive, type EventSource } from "../src/archive.ts";
import { Store } from "../src/store.ts";

const CONTRACT = "CAHJCILDR2NEJI7VSNCF7EPVTHAIEPQQMGGVL3JTYZZPREBGAYFACWIU";
const LAST_INDEX = 4294967295;

const idOf = (ledger: number, index: number) => `${(BigInt(ledger) << 32n).toString().padStart(19, "0")}-${String(index).padStart(10, "0")}`;
const timeOf = (ledger: number) => new Date(ledger * 5000).toISOString();

// A stand-in for the RPC: one entry per event, with the ledger it is in; it serves the ledgers from `oldest` to `latest`
let ledgers: number[];
let oldest: number;
let latest: number;
/** Ledgers one answer covers, as the real RPC limits them. */
let reach: number;
let store: Store;
let archive: EventArchive;

const chain = {
  getHealth: () => Promise.resolve({ oldestLedger: oldest, latestLedger: latest }),
  getLedgers: ({ startLedger }: { startLedger: number }) => Promise.resolve({ ledgers: [{ ledgerCloseTime: String(startLedger * 5) }] }),
  getEvents: ({ startLedger, cursor, limit }: { startLedger?: number; cursor?: string; limit: number }) => {
    const from = cursor === undefined ? (startLedger ?? 0) : Number(BigInt(cursor.split("-")[0] ?? 0) >> 32n);
    if (from < oldest || from > latest) return Promise.reject(new Error("startLedger must be within the ledger range"));
    const to = Math.min(from + reach, latest);
    const events = ledgers
      .map((ledger, i) => ({
        id: idOf(ledger, i),
        ledger,
        ledgerClosedAt: timeOf(ledger),
        txHash: String(i),
        topic: [xdr.ScVal.scvSymbol("rfq_paid")],
        value: xdr.ScVal.scvU32(i),
      }))
      .filter(({ id, ledger }) => ledger >= from && ledger <= to && (cursor === undefined || id > cursor))
      .slice(0, limit);
    const last = events.length === limit ? events.at(-1)?.id : undefined;
    return Promise.resolve({ events, cursor: last ?? idOf(to, LAST_INDEX), latestLedger: latest, oldestLedger: oldest });
  },
} as unknown as EventSource;

const kept = () => store.events(CONTRACT, "", 10_000).map(({ ledger }) => ledger);

beforeEach(() => {
  vi.spyOn(console, "error").mockReturnValue();
  [ledgers, oldest, latest, reach] = [[120, 120, 250], 100, 300, 50];
  store = new Store(":memory:");
  archive = new EventArchive(CONTRACT, store, chain);
});

it("copies what the network remembers, then only what is new, also after a restart", async () => {
  await archive.copy();
  expect(kept()).toEqual([120, 120, 250]);
  expect(store.archive(CONTRACT)).toMatchObject({ since: timeOf(110), until: 300 });
  ledgers.push(301, 320);
  latest = 320;
  await new EventArchive(CONTRACT, store, chain).copy();
  await archive.copy();
  expect(kept()).toEqual([120, 120, 250, 301, 320]);
  expect(store.archive(CONTRACT)).toMatchObject({ since: timeOf(110), until: 320 });
});

it("keeps what the network forgets", async () => {
  await archive.copy();
  [oldest, latest] = [260, 400];
  await archive.copy();
  expect(kept()).toEqual([120, 120, 250]);
  expect(store.archive(CONTRACT)).toMatchObject({ since: timeOf(110), until: 400 });
});

it("says it is complete only from after the days it missed", async () => {
  await archive.copy();
  ledgers.push(500, 700);
  [oldest, latest] = [600, 800];
  await archive.copy();
  expect(kept()).toEqual([120, 120, 250, 700]);
  expect(store.archive(CONTRACT)).toMatchObject({ since: timeOf(610), until: 800 });
});

it("loses nothing when a full page ends in the middle of a ledger or the network fails there", async () => {
  ledgers = Array<number>(1500).fill(120);
  const real = chain.getEvents.bind(chain);
  const flaky = vi.fn(real);
  flaky.mockImplementationOnce(real).mockRejectedValueOnce(new Error("down"));
  const failing = new EventArchive(CONTRACT, store, { ...chain, getEvents: flaky });
  await expect(failing.copy()).rejects.toThrow("down");
  expect(kept()).toHaveLength(1000);
  expect(store.archive(CONTRACT)?.until).toBe(119);
  await failing.copy();
  expect(kept()).toHaveLength(1500);
  expect(store.archive(CONTRACT)?.until).toBe(300);
});
