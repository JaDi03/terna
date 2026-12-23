import { afterEach, expect, it, vi } from "vitest";
import { closedRound, openBid, sealBid } from "../src/bid-envelope.ts";
import { closeSignature, DRAND_URLS } from "../src/drand.ts";
import { FIELD } from "../src/poseidon2.ts";
import { encryptionKeyOf } from "../src/sealed-box.ts";

// Two real signatures of quicknet, as any of its servers gives them
const ROUND = 1000n;
const SIGNATURE = "b44679b9a59af2ec876b1a6b1ad52ea9b1615fc3982b19576350f93447cb1125e342b73a8dd2bacbe47e4b6b63ed5e39";
const hosts: string[] = [];
const drand = (answers: Record<string, () => Promise<Response>>) => {
  hosts.length = 0;
  vi.stubGlobal("fetch", (url: string) => {
    const { origin } = new URL(url);
    hosts.push(origin);
    return (answers[origin] ?? (() => Promise.reject(new TypeError("fetch failed"))))();
  });
};
const signs = (signature: string) => () => Promise.resolve(Response.json({ round: 1000, signature }));
const [first = "", second = "", third = "", fourth = ""] = DRAND_URLS;

afterEach(() => {
  vi.unstubAllGlobals();
});

it("takes the signature from the first server that gives a real one", async () => {
  const other = `8${SIGNATURE.slice(1)}`;
  drand({ [first]: () => Promise.resolve(new Response("", { status: 500 })), [second]: signs(other), [third]: signs(SIGNATURE), [fourth]: signs(SIGNATURE) });
  expect(await closeSignature(ROUND)).toHaveLength(96);
  expect(hosts).toEqual([first, second, third]);
  // The ones that failed go last from then on
  await closeSignature(ROUND);
  expect(hosts.slice(3)).toEqual([third]);
});

it("fails when no server has it, and never with a signature of another round", async () => {
  drand(Object.fromEntries(DRAND_URLS.map((url) => [url, signs(SIGNATURE)])));
  await expect(closeSignature(ROUND + 1n)).rejects.toThrow("not its signature");
  expect(new Set(hosts)).toEqual(new Set(DRAND_URLS));
  drand({});
  await expect(closeSignature(ROUND)).rejects.toThrow("fetch failed");
});

it("seals a bid, and opens it with the signature of the contract, with every server down", async () => {
  drand({});
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const bid = { price: 5n, noteKey: FIELD - 1n, blinding: 2n, noteEncryptionKey: new Uint8Array(1216).fill(7) };
  const envelope = await sealBid(bid, [await encryptionKeyOf(seed)], "context", ROUND, seed);
  expect(await openBid(envelope, seed, "context", closedRound(ROUND, SIGNATURE))).toEqual(bid);
  expect(hosts).toEqual([]);
});
