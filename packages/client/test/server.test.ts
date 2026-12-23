import { afterEach, expect, it, vi } from "vitest";
import { testnet } from "../src/network.ts";
import { connect } from "../src/rpc-server.ts";
import { TernaServer } from "../src/server.ts";

const server = new TernaServer(testnet);
afterEach(() => {
  vi.unstubAllGlobals();
});

it("tells a document the server does not have from a server that fails", async () => {
  vi.stubGlobal("fetch", () => Promise.resolve(new Response("", { status: 404 })));
  expect(await server.request("ab".repeat(32))).toBeNull();
  vi.stubGlobal("fetch", () => Promise.resolve(new Response("", { status: 500 })));
  await expect(server.request("ab".repeat(32))).rejects.toThrow("unavailable");
});

it("asks a node only with headers any node lets a browser send", async () => {
  const headers: string[] = [];
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    headers.push(...new Headers(init.headers).keys());
    return Promise.resolve(Response.json({ jsonrpc: "2.0", id: 1, result: {} }));
  });
  await connect(testnet).getHealth();
  expect(headers).toContain("content-type");
  expect(headers.filter((name) => !["accept", "content-type"].includes(name))).toEqual([]);
});
