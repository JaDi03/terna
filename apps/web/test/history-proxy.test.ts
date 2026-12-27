import { createServer as createHttpServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createServer, type ViteDevServer } from "vite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { historyProxy } from "../history-proxy.ts";

const REQUEST = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getEvents", params: {} });
let bootnode: Server;
let asked: { path: string | undefined; headers: IncomingHttpHeaders; body: string }[];
let app: ViteDevServer | undefined;

const addressOf = (server: { address(): string | AddressInfo | null } | null) =>
  `http://127.0.0.1:${String((server?.address() as AddressInfo).port)}`;

beforeEach(async () => {
  asked = [];
  bootnode = createHttpServer((request, response) => {
    let body = "";
    request.on("data", (part: Buffer) => (body += part.toString()));
    request.on("end", () => {
      asked.push({ path: request.url, headers: request.headers, body });
      response.setHeader("Content-Type", "application/json").end('{"result":"history"}');
    });
  });
  await new Promise<void>((done) => bootnode.listen(0, "127.0.0.1", done));
});
afterEach(async () => {
  await app?.close();
  bootnode.close();
  vi.restoreAllMocks();
});

/** The development server of a copy that uses `pool`, when the public server keeps the history of "ours". */
async function start(pool: string) {
  app = await createServer({
    configFile: false,
    logLevel: "silent",
    // Leaves the cache of the real app alone
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: "127.0.0.1", port: 0, ws: false, proxy: historyProxy({ server: addressOf(bootnode), pool: "ours" }, pool) },
  });
  await app.listen();
  const url = addressOf(app.httpServer);
  return (path: string, headers = {}) =>
    fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: REQUEST });
}

it("gets the pool's history from the public server", async () => {
  const ask = await start("ours");
  const answer = await ask("/bootnode/");
  expect([answer.status, await answer.json()]).toEqual([200, { result: "history" }]);
  expect(asked.map(({ path, body }) => ({ path, body }))).toEqual([{ path: "/bootnode/", body: REQUEST }]);
});

it("gets what the contracts said from the public server too", async () => {
  const ask = await start("ours");
  for (const path of ["/api/events", "/api/events?contract=C1&about=AAAA%3D"]) expect((await ask(path)).status).toBe(200);
  expect(asked.map(({ path }) => path)).toEqual(["/api/events", "/api/events?contract=C1&about=AAAA%3D"]);
});

it("sends nothing the browser keeps for localhost", async () => {
  const ask = await start("ours");
  await ask("/bootnode/", { Cookie: "session=other-project", Authorization: "Bearer other-project", Origin: "http://localhost:5173" });
  expect(Object.keys(asked[0]?.headers ?? {}).sort()).toEqual(["connection", "content-length", "content-type", "host"]);
});

it("leaves every other path on the computer", async () => {
  const ask = await start("ours");
  for (const path of ["/bootnode/healthz", "/bootnodes/", "/x/bootnode/", "/api/eventsource", "/api/requests/00", "/x/api/events"]) await ask(path);
  expect(asked).toEqual([]);
});

it("does not ask it about another pool, and says so", async () => {
  const warn = vi.spyOn(console, "warn").mockReturnValue();
  const ask = await start("another");
  expect((await ask("/bootnode/")).status).toBe(404);
  expect(asked).toEqual([]);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("bootnode.json is for another pool"));
});

it("fails at once when the public server is down", async () => {
  const ask = await start("ours");
  await new Promise((done) => bootnode.close(done));
  expect((await ask("/bootnode/")).status).toBe(502);
});
