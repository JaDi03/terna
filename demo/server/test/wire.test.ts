import { expect, it } from "vitest";
import { decode, encode } from "../src/wire.ts";

it("gives back an audit as it was", () => {
  const audit = {
    rfq: { id: 3, closesAt: new Date("2026-01-01T00:00:00Z"), bond: 10_000_000n, winner: null },
    names: new Map([["ab", "Tour Supplier 1"]]),
    result: { bids: [{ secret: { price: 2n ** 200n, noteEncryptionKey: Uint8Array.of(1, 255) } }] },
    files: null,
  };
  expect(decode(encode(audit))).toEqual(audit);
});
