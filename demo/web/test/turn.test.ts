import { beforeEach, expect, it, vi } from "vitest";
import { clearTurn, rememberTurn } from "../src/turn.ts";

const TOKEN = "ab".repeat(32);
/** The browser and the demo's server are stand-ins. */
let held: { name: string }[];
const kept = new Map<string, string>();
const fetched = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
vi.stubGlobal("fetch", fetched);
vi.stubGlobal("navigator", { locks: { query: () => Promise.resolve({ held }) } });
vi.stubGlobal("localStorage", {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, value),
  removeItem: (key: string) => void kept.delete(key),
});

beforeEach(() => {
  held = [];
  kept.clear();
  fetched.mockReset().mockResolvedValue(Response.json({ status: "ended" }));
});

it("gives back once what a closed tab left borrowed", async () => {
  rememberTurn(TOKEN);
  expect(await clearTurn()).toBe(true);
  expect(await clearTurn()).toBe(true);
  expect(fetched).toHaveBeenCalledOnce();
  const [url, init] = fetched.mock.calls[0] ?? [];
  expect(url).toBe("/demo/runs/end");
  expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
});

it("leaves alone a tour that goes on in another tab", async () => {
  rememberTurn(TOKEN);
  held = [{ name: "terna-demo/tour" }];
  expect(await clearTurn()).toBe(false);
  expect(fetched).not.toHaveBeenCalled();
});

it("lets the person go on when the demo's server does not answer", async () => {
  rememberTurn(TOKEN);
  fetched.mockRejectedValue(new TypeError("fetch failed"));
  expect(await clearTurn()).toBe(true);
});
