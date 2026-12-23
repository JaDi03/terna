import { defaultChainInfo, roundAt } from "tlock-js";
import { describe, expect, it } from "vitest";
import { bidContext, fitsNote, openBid, sealBid, type BidSecret } from "../src/bid-envelope.ts";
import { ceilingCommitment, FIELD, noteCommitment } from "../src/poseidon2.ts";
import { encryptionKeyOf } from "../src/sealed-box.ts";

const seed = () => crypto.getRandomValues(new Uint8Array(32));
const MAX_ENVELOPE_BYTES = 4096;
const context = bidContext("CONTRACT", 7, "aa");
const bid: BidSecret = {
  price: 100_000_000_000n,
  noteKey: FIELD - 1n,
  blinding: FIELD - 2n,
  noteEncryptionKey: crypto.getRandomValues(new Uint8Array(1216)),
};

describe("commitments", () => {
  // Computed by circuits/terna-award/test/hashes.circom
  it("match the circuit", () => {
    expect(noteCommitment(3_000_000_000n, 1001n, 2001n)).toBe(
      15689823793181355345038561787186440469078046857175706482580886577210273604984n,
    );
    expect(noteCommitment(1n, FIELD - 1n, FIELD - 2n)).toBe(
      20897527745626874650842801675364480363846156715787358919930489407871657657087n,
    );
    expect(ceilingCommitment(7_770_000_000n, 3001n)).toBe(
      5239953587076005097545156642946353658156737327516595989294250226835597355231n,
    );
  });

  it("refuse numbers outside the field", () => {
    expect(() => noteCommitment(1n, FIELD, 1n)).toThrow("field");
    expect(fitsNote({ ...bid, blinding: FIELD }, 1n)).toBe(false);
  });
});

// These talk to the real drand network, and wait for its next server when one does not answer
describe("bid envelope", { timeout: 20_000 }, () => {
  it("opens for its readers once the round is out, and fits the contract", async () => {
    const [buyer, supplier] = [seed(), seed()];
    const readers = await Promise.all([buyer, supplier].map(encryptionKeyOf));
    const past = BigInt(roundAt(Date.now() - 30_000, defaultChainInfo));
    const envelope = await sealBid(bid, readers, context, past, supplier);
    expect(envelope.length).toBeLessThanOrEqual(MAX_ENVELOPE_BYTES);
    expect(await openBid(envelope, buyer, context)).toEqual(bid);
    expect(await openBid(envelope, seed(), context)).toBeNull();
    await expect(openBid(envelope, buyer, bidContext("CONTRACT", 8, "aa"))).rejects.toThrow();
  });

  it("stays closed before its round", async () => {
    const own = seed();
    const future = BigInt(roundAt(Date.now() + 3_600_000, defaultChainInfo));
    const envelope = await sealBid(bid, [await encryptionKeyOf(own)], context, future, own);
    await expect(openBid(envelope, own, context)).rejects.toThrow("too early");
  });

  it("is not sent if its own supplier cannot open it", async () => {
    await expect(sealBid(bid, [await encryptionKeyOf(seed())], context, 1n, seed())).rejects.toThrow("does not open");
  });
});
