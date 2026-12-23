import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Account, Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { afterEach, expect, it, vi } from "vitest";
import { testnet } from "../src/network.ts";
import { askOne, askTwo, failed, inOrder } from "../src/nodes.ts";
import { noteInPool } from "../src/private-pool.ts";
import { RfqReader } from "../src/rfq.ts";
import { connect, liveNode } from "../src/rpc-server.ts";

// Real HTTP servers that answer like a Stellar node, or fail like one
type Reply = (method: string) => { status?: number; body: unknown } | null;
const servers: Server[] = [];
const asked = new Map<string, string[]>();

async function node(reply: Reply): Promise<string> {
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (part: Buffer) => (body += part.toString()));
    request.on("end", () => {
      const { method } = JSON.parse(body) as { method: string };
      asked.get(url)?.push(method);
      const answer = reply(method);
      // Null: it takes the question and never answers
      if (!answer) return;
      response.writeHead(answer.status ?? 200, { "content-type": "application/json" });
      response.end(typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  asked.set(url, []);
  return url;
}
const says = (result: unknown): Reply => () => ({ body: { jsonrpc: "2.0", id: 1, result } });
const errs = (code: number): Reply => () => ({ body: { jsonrpc: "2.0", id: 1, error: { code, message: "no" } } });
const healthy = { status: "healthy", latestLedger: 7, oldestLedger: 1 };
/** An answer of a node that follows the ledger. */
const well = (reply: Reply): Reply => (method) => (method === "getHealth" ? says(healthy)(method) : reply(method));
const at = (latestLedger: number) => says({ events: [], cursor: "0", latestLedger, oldestLedger: 1, latestLedgerCloseTime: "1", oldestLedgerCloseTime: "1" });
const up = well(at(7));
/** Stopped at an old ledger: it answers everything, and only says so when asked about itself. */
const frozen: Reply = (method) => (method === "getHealth" ? errs(-32603) : at(3))(method);
const network = (rpcUrl: string, ...witnessUrls: string[]) => ({ ...testnet, rpcUrl, witnessUrls });
const count = (url: string) => asked.get(url)?.filter((method) => method !== "getHealth").length;
const ledger = async (...urls: [string, ...string[]]) => (await connect(network(...urls), 400).getEvents({ startLedger: 1, filters: [] })).latestLedger;

afterEach(() => {
  vi.useRealTimers();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

it.each<[string, Reply]>([
  ["answers 500", () => ({ status: 500, body: "oops" })],
  ["turns it away", () => ({ status: 429, body: {} })],
  ["never answers", () => null],
  ["answers a web page", () => ({ body: "<html></html>" })],
  ["has a fault of its own", well(errs(-32603))],
  ["takes no more questions", well(errs(-32005))],
  ["no longer follows the ledger", frozen],
])("asks the next node when one %s, and leaves that one for last", async (_what, reply) => {
  const [bad, good] = [await node(reply), await node(up)];
  expect(await ledger(bad, good)).toBe(7);
  expect(await ledger(bad, good)).toBe(7);
  expect([count(bad), count(good)]).toEqual([1, 2]);
});

it("asks the next node when one is switched off", async () => {
  expect(await ledger("http://127.0.0.1:1", await node(up))).toBe(7);
});

it("takes a no to the question as the answer", async () => {
  const [first, spare] = [await node(well(errs(-32600))), await node(up)];
  await expect(ledger(first, spare)).rejects.toMatchObject({ code: -32600 });
  expect(count(spare)).toBe(0);
});

it("says what failed first when no node answers", async () => {
  await expect(ledger(await node(errs(-32603)), await node(() => ({ status: 500, body: "" })))).rejects.toMatchObject({ code: -32603 });
});

it("still reads what the network said last when all of it stands still, but believes no single node", async () => {
  expect(await ledger(await node(frozen), await node(frozen))).toBe(3);
  await expect(ledger(await node(frozen))).rejects.toThrow("not up to date");
});

it("asks a node about itself once a minute, not at every question", async () => {
  const url = await node(up);
  for (let i = 0; i < 3; i++) await ledger(url);
  expect(asked.get(url)?.filter((method) => method === "getHealth")).toHaveLength(1);
});

it("goes back to the usual node after a while", () => {
  failed("a");
  expect(inOrder(["a", "b"], (url) => url)).toEqual(["b", "a"]);
  vi.useFakeTimers({ now: Date.now() + 5 * 60_000 });
  expect(inOrder(["a", "b"], (url) => url)).toEqual(["a", "b"]);
});

it("never takes a transaction for refused when the node that failed may have sent it", async () => {
  const source = Keypair.random();
  const transaction = new TransactionBuilder(new Account(source.publicKey(), "1"), { fee: "100", networkPassphrase: testnet.passphrase })
    .setTimeout(60)
    .build();
  const send = async (first: Reply, second: Reply) => (await connect(network(await node(well(first)), await node(well(second))), 400).sendTransaction(transaction)).status;
  const answer = (status: string) => says({ status, hash: "aa", latestLedger: 1, latestLedgerCloseTime: "1" });
  await expect(send(() => null, answer("ERROR"))).rejects.toThrow();
  expect(await send(() => null, answer("PENDING"))).toBe("PENDING");
  expect(await send(() => null, answer("DUPLICATE"))).toBe("DUPLICATE");
  expect(await send(answer("ERROR"), answer("PENDING"))).toBe("ERROR");
});

it("picks for the pool a node that is up", async () => {
  const [bad, good] = [await node(errs(-32603)), await node(up)];
  expect(await liveNode(network(bad, good))).toBe(good);
  expect(await liveNode(network(bad))).toBe(bad);
});

it("never counts one node as two", async () => {
  const [bad, good, other] = [await node(frozen), await node(up), await node(up)];
  const ask = async ({ network: { rpcUrl } }: RfqReader) => {
    await connect({ rpcUrl }).getEvents({ startLedger: 1, filters: [] });
    return rpcUrl;
  };
  expect((await askTwo(new RfqReader(network(bad, good, other)).nodes, ask)).sort()).toEqual([good, other].sort());
  await expect(askTwo(new RfqReader(network(bad, good)).nodes, ask)).rejects.toThrow("second node");
  await expect(askTwo(new RfqReader(network(good)).nodes, ask)).rejects.toThrow("second node");
  // Each of them is one node, with no other to turn to
  for (const { network: alone } of new RfqReader(network(bad, good, other)).nodes) expect(alone.witnessUrls).toEqual([]);
});

it("gives what the first whole answer says, never pieces of two", async () => {
  const ask = (name: string) => (name === "down" ? Promise.reject(new Error("down")) : Promise.resolve(name));
  expect(await askOne(["down", "b", "c"], ask)).toBe("b");
  await expect(askOne(["down"], ask)).rejects.toThrow("down");
});

it("does not say whether a note is in the pool until two nodes agree", async () => {
  const pool = (events: unknown[]): Reply => (method) => ({
    body: {
      jsonrpc: "2.0",
      id: 1,
      result: method === "getHealth" ? { status: "healthy", oldestLedger: 1, latestLedger: 20 } : { events, cursor: `${String(20n << 32n)}-0`, latestLedger: 20 },
    },
  });
  const event = { type: "contract", ledger: 9, id: "1", topic: [], value: "AAAAAQ==", txHash: "aa", contractId: testnet.poolContract };
  const [has, late, also] = [await node(pool([event])), await node(pool([])), await node(pool([event]))];
  await expect(noteInPool(network(has, late), 1n)).rejects.toMatchObject({ problem: "unconfirmed" });
  expect(await noteInPool(network(has, also), 1n)).toBe(true);
  expect(await noteInPool(network(late, await node(pool([]))), 1n)).toBe(false);
});
