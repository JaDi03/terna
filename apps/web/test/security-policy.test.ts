import { readFileSync } from "node:fs";
import { DRAND_URLS } from "@terna/client";
import { testnet } from "@terna/client/network";
import { expect, it } from "vitest";

const caddyfile = readFileSync(new URL("../../../deploy/Caddyfile", import.meta.url), "utf8");

it("lets the page contact the nodes and the drand servers it asks, and nobody else", () => {
  const allowed = /connect-src ([^;]+);/.exec(caddyfile)?.[1]?.split(" ");
  const nodes = [testnet.rpcUrl, ...testnet.witnessUrls].map((url) => new URL(url).origin);
  expect(allowed?.sort()).toEqual(["'self'", ...DRAND_URLS, ...nodes].sort());
});
