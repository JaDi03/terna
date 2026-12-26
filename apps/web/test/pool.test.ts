import { deriveCompanyKeys, noteCommitment, testnet, type Note } from "@terna/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openPool, type Sdk } from "../src/pool/pool.ts";

// A stand-in for the pool SDK that, like the real one, opens a database only once at a time
let isOpen: boolean;
let opens: boolean[];
let failing: string;
const step = <T>(name: string, value: T) => (name === failing ? Promise.reject(new Error(`${name} is down`)) : Promise.resolve(value));
const dispose = vi.fn();
/** Nodes that are down, and the ones the balance was read from. */
let down: string[];
let used: string[];
let notes: Note[];
/** Notes the pool was asked to create in the last proof. */
let created: string[];
/** Notes the last proof spent. */
let spentIds: string[];
const pool = {
  balance: () => Promise.resolve(5n),
  notes: () => Promise.resolve(notes),
  proveForContract: ({ inputNoteIds, outputAmounts, outputBlindings }: { inputNoteIds: string[]; outputAmounts: bigint[]; outputBlindings: string[] }) => {
    spentIds = inputNoteIds;
    created = outputAmounts.map((amount, i) => noteCommitment(amount, 1n, BigInt(outputBlindings[i] ?? "")).toString());
    return Promise.resolve({ proofXdr: "", extDataXdr: "", outputCommitments: created });
  },
};
const account = {
  derivePrivacyKeys: () => step("keys", { notePublicKey: "0x01", encryptionPublicKey: "0x02" }),
  pool: () => step("pool", pool),
};
const sdk = {
  default: () => Promise.resolve(),
  Storage: {
    open: ({ createNew }: { createNew: boolean }) => {
      opens.push(createNew);
      if (isOpen) return Promise.reject(new Error("Another tab has this database open"));
      isOpen = true;
      const close = () => {
        isOpen = false;
        return step("close", undefined);
      };
      return Promise.resolve({ close });
    },
  },
  bootnodeRequired: () => step("history", false),
  Client: { new: ({ rpcUrl }: { rpcUrl: string }) => step("client", { account: () => step("account", account), dispose: () => { dispose(rpcUrl); }, sync: () => (down.includes(rpcUrl) ? Promise.reject(new Error("fetch failed")) : Promise.resolve(void used.push(rpcUrl))) }) },
} as unknown as Sdk;
const open = async () => openPool(await deriveCompanyKeys(new Uint8Array(32).fill(7)), testnet, () => Promise.resolve(sdk));

beforeEach(() => {
  opens = [];
  isOpen = false;
  failing = "";
  notes = [];
  down = [];
  used = [];
  dispose.mockReset();
  vi.stubGlobal("location", { href: "http://localhost:5173/balance" });
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json({})));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it.each(["history", "client", "account", "keys", "pool"])("opens on the second try when the %s failed on the first", async (name) => {
  failing = name;
  await expect(open()).rejects.toThrow(`${name} is down`);
  expect(dispose).toHaveBeenCalledTimes(["history", "client"].includes(name) ? 0 : 1);
  failing = "";
  expect(await (await open()).balance()).toBe(5n);
});

it("moves to another node when the one it reads from goes down, and says so when none is left", async () => {
  vi.stubGlobal("fetch", (url: string | URL) =>
    down.includes(String(url).replace(/\/$/, "")) ? Promise.reject(new TypeError("fetch failed")) : Promise.resolve(Response.json({ jsonrpc: "2.0", id: 1, result: { status: "healthy" } })),
  );
  const wallet = await open();
  await wallet.sync();
  down = [testnet.rpcUrl];
  await Promise.all([wallet.sync(), wallet.notes()]);
  expect(new Set(used)).toEqual(new Set([testnet.rpcUrl, testnet.witnessUrls[0]]));
  await vi.waitFor(() => {
    expect(dispose).toHaveBeenCalledTimes(1);
  });
  down = [testnet.rpcUrl, ...testnet.witnessUrls];
  await expect(wallet.sync()).rejects.toThrow("fetch failed");
});

it("keeps the balance it had when moving to another node fails half way", async () => {
  const answers = (url: string | URL) =>
    down.includes(String(url).replace(/\/$/, "")) ? Promise.reject(new TypeError("fetch failed")) : Promise.resolve(Response.json({ jsonrpc: "2.0", id: 1, result: { status: "healthy" } }));
  vi.stubGlobal("fetch", answers);
  down = [testnet.rpcUrl];
  const wallet = await open();
  down = testnet.witnessUrls;
  failing = "account";
  await expect(wallet.sync()).rejects.toThrow("account is down");
  expect(dispose).toHaveBeenCalledTimes(1);
  failing = "";
  await wallet.sync();
  await wallet.close();
  expect(used.at(-1)).toBe(testnet.rpcUrl);
  expect(dispose).toHaveBeenCalledTimes(3);
});

it("frees both nodes' clients when it is closed after a move that failed half way", async () => {
  const answers = (url: string | URL) =>
    down.includes(String(url).replace(/\/$/, "")) ? Promise.reject(new TypeError("fetch failed")) : Promise.resolve(Response.json({ jsonrpc: "2.0", id: 1, result: { status: "healthy" } }));
  vi.stubGlobal("fetch", answers);
  const wallet = await open();
  down = [testnet.rpcUrl];
  failing = "account";
  await expect(wallet.sync()).rejects.toThrow("account is down");
  await wallet.close();
  expect(dispose.mock.calls.flat()).toEqual([testnet.witnessUrls[0], testnet.rpcUrl]);
});

it("does not call a withdrawal unsent on the word of one node", async () => {
  const wallet = await open();
  notes = [{ id: "1", amount: 10n, spent: false, pending: false }];
  const { spent } = await wallet.proveSpend("G", 4n);
  const event = { type: "contract", ledger: 9, id: "1", topic: [], value: "AAAAAQ==", txHash: "aa", contractId: testnet.poolContract };
  vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
    const { method } = JSON.parse(init.body) as { method: string };
    const result = method === "getHealth" ? { oldestLedger: 1, latestLedger: 20 } : { events: [event], cursor: `${String(20n << 32n)}-0`, latestLedger: 20 };
    return Promise.resolve(Response.json({ jsonrpc: "2.0", id: 1, result }));
  });
  // Its own node still shows the note as unspent, but the pool already took the proof
  expect(await spent()).toBe(true);
});

it("says that Terna is open in another tab only when it is", async () => {
  await open();
  // The waits between tries, without waiting
  vi.stubGlobal("setTimeout", (run: () => void) => setImmediate(run));
  opens = [];
  await expect(open()).rejects.toMatchObject({ problem: "in-use" });
  // Each one waits two seconds in the SDK, and a busy database is never opened as a new one
  expect(opens).toEqual([false, false, false]);
});

it("tells its own withdrawal from another one that spent the same notes", async () => {
  const note = (id: string, amount: bigint, spent = false): Note => ({ id, amount, spent, pending: false });
  // The RPC of a pool where nobody created the note asked for
  const answers = { getHealth: { oldestLedger: 1, latestLedger: 20 }, getEvents: { events: [], cursor: `${String(20n << 32n)}-0`, latestLedger: 20 } };
  const wallet = await open();
  vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
    const { method } = JSON.parse(init.body) as { method: keyof typeof answers };
    return Promise.resolve(Response.json({ jsonrpc: "2.0", id: 1, result: answers[method] }));
  });
  notes = [note("1", 10n)];
  const { spent } = await wallet.proveSpend("G", 4n);
  expect(await spent()).toBe(false);
  // Another withdrawal took the note first: its change is not the one of this proof
  notes = [note("1", 10n, true), note("2", 6n)];
  expect(await spent()).toBe(false);
  notes = [note("1", 10n, true), note(created[0] ?? "", 6n)];
  expect(await spent()).toBe(true);
});

it("spends no note in a deposit, so its public account never shows one that another account may show", async () => {
  notes = [{ id: "1", amount: 100n, spent: false, pending: false }];
  await (await open()).proveDeposit(5000n);
  expect(spentIds).toEqual([]);
});

it("makes the movements of a balance wait for each other, even after one fails", async () => {
  const wallet = await open();
  const order: string[] = [];
  const move = (name: string, fails = false) => async () => {
    order.push(`${name} starts`);
    await Promise.resolve();
    order.push(`${name} ends`);
    if (fails) throw new Error(name);
    return name;
  };
  const [first, second] = await Promise.allSettled([wallet.alone(move("deposit", true)), wallet.alone(move("payment"))]);
  expect([first.status, second.status]).toEqual(["rejected", "fulfilled"]);
  expect(order).toEqual(["deposit starts", "deposit ends", "payment starts", "payment ends"]);
});

it("opens once the page before a reload lets go of the database", async () => {
  const before = await open();
  const after = open();
  await new Promise((resolve) => setTimeout(resolve, 100));
  await before.close();
  await expect(after).resolves.toBeDefined();
});

it("frees the database although the client is still reading when the company signs out", async () => {
  const wallet = await open();
  dispose.mockImplementationOnce(() => {
    throw new Error("still reading");
  });
  await expect(wallet.close()).rejects.toThrow("still reading");
  await expect(open()).resolves.toBeDefined();
});
