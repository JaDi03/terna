import { defaultChainInfo, roundAt } from "tlock-js";
import { expect, it } from "vitest";
import { openCeiling, readCeiling, sealCeiling } from "../src/ceiling.ts";
import { closeSignature, closingRound, publishedAt } from "../src/drand.ts";
import { toHex } from "../src/hex.ts";
import { testnet } from "../src/network.ts";
import type { RfqView } from "../src/rfq.ts";
import { encryptionKeyOf } from "../src/sealed-box.ts";

const seed = () => crypto.getRandomValues(new Uint8Array(32));
const [buyer, auditor, stranger] = [seed(), seed(), seed()];
const readers = [await encryptionKeyOf(buyer), await encryptionKeyOf(auditor)];
const requestHash = "cc".repeat(32);
const contract = testnet.rfqContract;

// The signature comes from the real drand network
it("opens for the buyer and the auditor after the deadline, and only as the contract holds it", { timeout: 20_000 }, async () => {
  const round = BigInt(roundAt(Date.now() - 60_000, defaultChainInfo));
  const rfq = { id: 9, requestHash, drandRound: round, drandSignature: toHex(await closeSignature(round)), hasCeiling: true } as RfqView;
  const sealed = await sealCeiling(50_000_000n, readers, contract, requestHash, round, buyer);
  for (const key of [buyer, auditor]) expect((await openCeiling(contract, rfq, sealed, key)).amount).toBe(50_000_000n);
  await expect(openCeiling(contract, rfq, sealed, stranger)).rejects.toThrow("does not open");
  await expect(openCeiling(contract, { ...rfq, drandSignature: null }, sealed, buyer)).rejects.toThrow("still sealed");
  await expect(openCeiling(contract, rfq, { ...sealed, commitment: 1n }, buyer)).rejects.toThrow("not the one");
  // Another RFQ cannot pass this one off as its own
  await expect(openCeiling(contract, { ...rfq, requestHash: "dd".repeat(32) }, sealed, buyer)).rejects.toThrow();
  // An answer that is missing is never taken as "no maximum"
  await expect(readCeiling(testnet, { ceiling: () => Promise.resolve(null) }, rfq, buyer)).rejects.toThrow("did not give");
  expect(await readCeiling(testnet, { ceiling: () => Promise.resolve(null) }, { ...rfq, hasCeiling: false }, buyer)).toBeNull();
});

it("picks the same round as the contract: the first one 30 seconds after the deadline", () => {
  for (let second = 0; second < 6; second++) {
    const closesAt = new Date((1_798_300_000 + second) * 1000);
    const wait = publishedAt(closingRound(closesAt)).getTime() - closesAt.getTime();
    expect(wait).toBeGreaterThanOrEqual(30_000);
    expect(wait).toBeLessThan(33_000);
  }
});
