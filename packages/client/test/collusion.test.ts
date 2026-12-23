import { describe, expect, it } from "vitest";
import { findCollusion, type PricedRfq } from "../src/collusion.ts";

const rfq = (id: number, winner: string | null, prices: Record<string, bigint>): PricedRfq => ({
  id,
  closesAt: new Date(id * 1000),
  winner,
  bids: Object.entries(prices).map(([supplier, price]) => ({ supplier, price })),
});
const kinds = (rfqs: PricedRfq[]) => findCollusion(rfqs).map(({ kind }) => kind);

describe("findCollusion", () => {
  it("says nothing about ordinary competition", () => {
    expect(kinds([rfq(1, "a", { a: 50n, b: 71n }), rfq(2, "a", { a: 60n, b: 65n }), rfq(3, "b", { a: 90n, b: 80n }), rfq(4, "b", { a: 40n, b: 31n })])).toEqual([]);
  });

  it("needs three RFQs before it calls something a pattern", () => {
    expect(kinds([rfq(1, "a", { a: 50n, b: 60n }), rfq(2, "a", { a: 70n, b: 84n })])).toEqual([]);
  });

  it("finds identical prices in one RFQ", () => {
    expect(findCollusion([rfq(7, "a", { a: 50n, b: 50n, c: 60n })])).toEqual([{ kind: "same-price", suppliers: ["a", "b"], rfqs: [7] }]);
  });

  it("finds a supplier that only bids to lose to another", () => {
    const rfqs = [rfq(1, "b", { a: 60n, b: 50n }), rfq(2, "b", { a: 95n, b: 70n }), rfq(3, "b", { a: 43n, b: 40n })];
    expect(findCollusion(rfqs)).toEqual([{ kind: "always-loses", suppliers: ["b", "a"], rfqs: [1, 2, 3] }]);
  });

  it("finds prices that are always the same distance apart", () => {
    const rfqs = [rfq(1, "a", { a: 5000n, b: 5500n }), rfq(2, "c", { a: 7000n, b: 7701n, c: 1n }), rfq(3, null, { a: 9000n, b: 9900n })];
    expect(findCollusion(rfqs)).toEqual([{ kind: "same-gap", suppliers: ["a", "b"], rfqs: [1, 2, 3] }]);
  });

  it("finds a group that takes turns, in the order the RFQs closed", () => {
    const rfqs = [rfq(3, "a", { a: 40n, b: 47n }), rfq(1, "a", { a: 50n, b: 71n }), rfq(2, "b", { a: 90n, b: 80n })];
    expect(findCollusion(rfqs)).toEqual([{ kind: "rotation", suppliers: ["a", "b"], rfqs: [1, 2, 3] }]);
  });
});
