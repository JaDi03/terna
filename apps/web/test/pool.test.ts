import { deriveCompanyKeys, noteCommitment, testnet, type Note } from "@terna/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openPool, type Sdk } from "../src/pool/pool.ts";

// A stand-in for the pool SDK that, like the real one, opens a database only once at a time
let isOpen: boolean;
let failing: string;
const step = <T>(name: string, value: T) => (name === failing ? Promise.reject(new Error(`${name} is down`)) : Promise.resolve(value));
const dispose = vi.fn();
let notes: Note[];
/** Notes the pool was asked to create in the last proof. */
let created: string[];
const pool = {
  balance: () => Promise.resolve(5n),
  notes: () => Promise.resolve(notes),
  proveForContract: ({ outputAmounts, outputBlindings }: { outputAmounts: bigint[]; outputBlindings: string[] }) => {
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
    open: () => {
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
  Client: { new: () => step("client", { account: () => step("account", account), dispose, sync: () => Promise.resolve() }) },
} as unknown as Sdk;
const open = async () => openPool(await deriveCompanyKeys(new Uint8Array(32).fill(7)), testnet, () => Promise.resolve(sdk));

beforeEach(() => {
  isOpen = false;
  failing = "";
  notes = [];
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

it("says that Terna is open in another tab only when it is", async () => {
  await open();
  await expect(open()).rejects.toMatchObject({ problem: "in-use" });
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
