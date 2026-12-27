import { auditFromChain, openRequest, readPrices, type AuditorKeys } from "@terna/client";
import { afterEach, expect, it, vi } from "vitest";
import { auditSigner, network, reader, server } from "../src/chain.ts";
import { localDesk } from "../src/session/local-desk.ts";

vi.mock("@terna/client", async (original) => ({
  ...(await original<object>()),
  auditFromChain: vi.fn(() => Promise.resolve("audit")),
  openRequest: vi.fn(() => Promise.resolve("document")),
  readPrices: vi.fn(() => Promise.resolve("prices")),
}));

const viewKey = `0x${"ab".repeat(32)}`;
const identity = { publicKey: () => "auditor" } as unknown as NonNullable<AuditorKeys["identity"]>;
const files = { reportHash: "aa", recordHash: "bb" };
const stray = { changeNote: 1n, amount: 2n };

afterEach(() => {
  vi.restoreAllMocks();
});

it("signs with the keys that were loaded", async () => {
  const sent = { status: "sent", hash: "cc" } as const;
  const rule = vi.spyOn(auditSigner, "rule").mockResolvedValue(sent);
  const anchor = vi.spyOn(auditSigner, "anchor").mockResolvedValue(sent);
  const confirm = vi.spyOn(auditSigner, "confirmStray").mockResolvedValue(true);
  const desk = localDesk({ viewKey, identity });
  expect(desk.canSign).toBe(true);
  expect(await desk.rule(3, "supplier", false)).toBe(sent);
  expect(await desk.anchor(3, files)).toBe(sent);
  expect(await desk.confirmStray(3, "supplier", stray)).toBe(true);
  expect(rule).toHaveBeenCalledWith({ viewKey, identity }, 3, "supplier", false);
  expect(anchor).toHaveBeenCalledWith({ viewKey, identity }, 3, files);
  expect(confirm).toHaveBeenCalledWith({ viewKey, identity }, 3, "supplier", stray);
});

it("signs nothing with a view key alone", async () => {
  const calls = [vi.spyOn(auditSigner, "rule"), vi.spyOn(auditSigner, "anchor"), vi.spyOn(auditSigner, "confirmStray")];
  const desk = localDesk({ viewKey, identity: null });
  expect(desk.canSign).toBe(false);
  await expect(desk.rule(3, "supplier", true)).rejects.toThrow("cannot sign");
  await expect(desk.anchor(3, files)).rejects.toThrow("cannot sign");
  await expect(desk.confirmStray(3, "supplier", stray)).rejects.toThrow("cannot sign");
  for (const call of calls) expect(call).not.toHaveBeenCalled();
});

it("opens quotes, documents and prices with the view key", async () => {
  const desk = localDesk({ viewKey, identity: null });
  expect(await desk.audit(3)).toBe("audit");
  expect(vi.mocked(auditFromChain).mock.lastCall?.slice(2)).toEqual([viewKey, 3]);
  expect(await desk.prices(20)).toBe("prices");
  expect(vi.mocked(readPrices)).toHaveBeenCalledWith(network, reader, viewKey, 20);

  const body = new Uint8Array([1]);
  vi.spyOn(server, "request").mockResolvedValueOnce(body).mockResolvedValueOnce(null);
  expect(await desk.request("hash")).toBe("document");
  expect(vi.mocked(openRequest).mock.lastCall?.slice(0, 2)).toEqual([body, "hash"]);
  expect(await desk.request("hash")).toBeNull();
});
