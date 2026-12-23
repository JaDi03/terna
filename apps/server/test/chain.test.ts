import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { connect } from "@terna/client";
import { within } from "../src/chain.ts";

let silent: Server;
beforeAll(async () => {
  // Takes every request and never answers
  silent = createServer(() => undefined);
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
});
afterAll(() => {
  silent.closeAllConnections();
  silent.close();
});

it("gives up on a node that takes the request and never answers", async () => {
  const { port } = silent.address() as AddressInfo;
  const chain = connect({ rpcUrl: `http://127.0.0.1:${String(port)}` }, 300);
  await expect(chain.getLatestLedger()).rejects.toThrow();
}, 5000);

it("gives up on work that takes too long, and passes on the rest", async () => {
  await expect(within(new Promise(() => undefined), 50)).rejects.toThrow("no answer in time");
  expect(await within(Promise.resolve(1), 50)).toBe(1);
  await expect(within(Promise.reject(new Error("down")), 50)).rejects.toThrow("down");
});
