import { beforeEach, expect, it, vi } from "vitest";
import { dropDraft, forgetSession, isCurrent, isKept, keepSession, markLeft, readDraft, restoreSession, saveDraft } from "../src/session/vault.ts";

// Stand-ins for the browser's storage; the encryption is real
let keys: Map<string, unknown>;
let tab: Record<string, string>;
const answer = <T>(result: T) => {
  const request = { result, onsuccess: null as (() => void) | null };
  queueMicrotask(() => request.onsuccess?.());
  return request;
};
const store = {
  get: (id: string) => answer(keys.get(id)),
  put: (key: unknown, id: string) => answer(void keys.set(id, key)),
  delete: (id: string) => answer(void keys.delete(id)),
};
const database = { transaction: () => ({ objectStore: () => store }), close: () => undefined };
const methods = {
  getItem: (name: string) => tab[name] ?? null,
  setItem: (name: string, value: string) => void (tab[name] = value),
  removeItem: (name: string) => {
    Reflect.deleteProperty(tab, name);
  },
};

beforeEach(() => {
  vi.useRealTimers();
  keys = new Map();
  tab = {};
  vi.stubGlobal("indexedDB", { open: () => answer(database) });
  vi.stubGlobal(
    "sessionStorage",
    new Proxy(methods, {
      ownKeys: () => Object.keys(tab),
      getOwnPropertyDescriptor: (_, name) => (String(name) in tab ? { enumerable: true, configurable: true, value: tab[String(name)] } : undefined),
    }),
  );
  vi.spyOn(console, "error").mockReturnValue();
});

const secret = new Uint8Array(32).fill(7);

it("gives the company back after a reload, and keeps neither its secret nor a price readable", async () => {
  await keepSession(secret);
  await saveDraft("a/quote/1", { price: ["1234.5"] });
  expect(await restoreSession()).toEqual(secret);
  expect(await readDraft("a/quote/1")).toEqual({ price: ["1234.5"] });
  const stored = JSON.stringify(tab);
  expect(stored).not.toContain("1234.5");
  expect(stored).not.toContain(btoa(String.fromCharCode(...secret)));
  const [key] = [...keys.values()] as CryptoKey[];
  expect(key?.extractable).toBe(false);
});

it("leaves nothing behind when the company signs out", async () => {
  await keepSession(secret);
  await saveDraft("a/new-rfq", { title: ["Paper"] });
  await forgetSession();
  expect(tab).toEqual({});
  expect(keys.size).toBe(0);
  expect(await restoreSession()).toBeNull();
  await saveDraft("a/new-rfq", { title: ["Paper"] });
  expect(tab).toEqual({});
});

it("asks to sign in again after 12 hours, without its key, or with something it cannot read", async () => {
  await keepSession(secret);
  vi.useFakeTimers({ now: Date.now() + 12 * 3600_000 + 1, toFake: ["Date"] });
  expect(isCurrent()).toBe(false);
  vi.useRealTimers();
  keys.clear();
  expect(await restoreSession()).toBeNull();
  tab["terna/session/v1"] = "not json";
  expect(await restoreSession()).toBeNull();
  expect(tab).toEqual({});
});

it("does not take one draft for another, and forgets a sent one", async () => {
  await keepSession(secret);
  await saveDraft("a/quote/1", { price: ["5"] });
  tab["terna/draft/a/quote/2"] = tab["terna/draft/a/quote/1"] ?? "";
  expect(await readDraft("a/quote/2")).toEqual({});
  dropDraft("a/quote/1");
  expect(await readDraft("a/quote/1")).toEqual({});
});

it("comes back from a reload, but not in a closed tab that somebody opens later", async () => {
  await keepSession(secret);
  markLeft();
  expect(await restoreSession()).toEqual(secret);
  // Back on the page, being on it for long does not count as having left
  vi.useFakeTimers({ now: Date.now() + 3600_000, toFake: ["Date"] });
  expect(isCurrent()).toBe(true);
  markLeft();
  vi.setSystemTime(Date.now() + 2 * 60_000);
  // Still there to be cleared, so reloading once more does not bring it back
  expect(isKept()).toBe(true);
  expect(await restoreSession()).toBeNull();
  markLeft();
  expect(isKept()).toBe(false);
  expect(await restoreSession()).toBeNull();
});
