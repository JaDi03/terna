import { Address } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { judge, rulingMessage, type Decision } from "../src/audit.ts";
import { toHex } from "../src/hex.ts";
import { testnet } from "../src/network.ts";
import { hasLapsed, type Lapse } from "../src/lapse.ts";
import type { BidStanding, OpenedBid } from "../src/open-bids.ts";
import type { BidView, Phase } from "../src/rfq.ts";

const closesAt = new Date("2026-01-01T00:00:00Z");
const soon = new Date("2026-01-02T00:00:00Z");
const bid = (supplier: string, price: bigint, standing: BidStanding = "valid"): OpenedBid => ({
  supplier,
  commitment: 1n,
  standing,
  secret: { price, noteKey: 1n, blinding: 1n, noteEncryptionKey: new Uint8Array(1) },
});
const bond = (supplier: string, state: BidView["bond"] = "Held") => ({ supplier, bond: state });
const clean: Decision = { outcome: "awarded", invalid: [], removed: [], cancelledAfterClose: false, transaction: "tx", at: soon };
const rfq = (phase: Phase, winner: string | null = null) => ({ phase, winner, closesAt, hasCeiling: false });
/** Paid through the contract, unless a test says otherwise. */
const check = (
  about: ReturnType<typeof rfq>,
  opened: OpenedBid[],
  bonds: ReturnType<typeof bond>[],
  decision: Decision | null,
  now: Date,
  paid: boolean | null = about.phase === "paid",
  lapse: Lapse | null = null,
) => judge(about, opened, bonds, decision, paid, lapse, now);
const kinds = ({ verdict, findings }: ReturnType<typeof judge>) => [verdict, ...findings.map(({ kind }) => kind)];

describe("judging an RFQ", () => {
  const bids = [bid("a", 5n), bid("b", 7n)];
  const bonds = [bond("a"), bond("b")];

  it("passes a paid award to the lowest valid bid", () => {
    expect(kinds(check(rfq("paid", "a"), bids, bonds, clean, soon))).toEqual(["pass"]);
  });

  it("passes an award that marked a bad envelope", () => {
    const opened = [bid("a", 5n, "invalid"), bid("b", 7n)];
    const marked = [bond("a", "Invalid"), bond("b")];
    expect(kinds(check(rfq("paid", "b"), opened, marked, { ...clean, invalid: ["a"] }, soon))).toEqual(["pass"]);
  });

  it("finds a false mark, also once its deposit was given back", () => {
    for (const state of ["Invalid", "Held", "Refunded"] as const) {
      const decision = { ...clean, invalid: ["a"] };
      const result = check(rfq("paid", "b"), bids, [bond("a", state), bond("b")], decision, soon);
      expect(result.findings).toEqual([{ kind: "false-mark", supplier: "a" }]);
      expect(result.verdict).toBe("fraud");
    }
  });

  it("finds a false mark on a supplier that was removed too", () => {
    const decision = { ...clean, invalid: ["a"], removed: ["a"] };
    expect(kinds(check(rfq("paid", "b"), bids, bonds, decision, soon))).toEqual(["fraud", "false-mark"]);
  });

  it("finds a bid that should not have counted, and a winner that is not the lowest", () => {
    const opened = [bid("a", 5n, "invalid"), bid("b", 7n)];
    expect(kinds(check(rfq("paid", "a"), opened, bonds, clean, soon))).toEqual(["fraud", "unmarked-invalid", "not-lowest"]);
    expect(kinds(check(rfq("paid", "b"), bids, bonds, clean, soon))).toEqual(["fraud", "not-lowest"]);
  });

  it("does not count a removed supplier's lower bid", () => {
    expect(kinds(check(rfq("paid", "b"), bids, bonds, { ...clean, removed: ["a"] }, soon))).toEqual(["pass"]);
  });

  it("waits for the payment for 14 days", () => {
    const late = new Date(closesAt.getTime() + 14 * 24 * 3600_000);
    expect(kinds(check(rfq("awarded", "a"), bids, bonds, clean, new Date(late.getTime() - 1)))).toEqual(["unpaid"]);
    expect(kinds(check(rfq("awarded", "a"), bids, bonds, clean, late))).toEqual(["fraud", "unpaid"]);
  });

  it("does not call it fraud when the network no longer remembers whether it was paid", () => {
    const late = new Date(closesAt.getTime() + 15 * 24 * 3600_000);
    expect(kinds(check(rfq("awarded", "a"), bids, bonds, clean, late, null))).toEqual(["incomplete"]);
    expect(kinds(check(rfq("awarded", "a"), bids, bonds, clean, soon, null))).toEqual(["unpaid"]);
  });

  it("takes a payment that reached the winner without the contract as a payment", () => {
    const late = new Date(closesAt.getTime() + 20 * 24 * 3600_000);
    expect(kinds(check(rfq("awarded", "a"), bids, bonds, clean, late, true))).toEqual(["pass"]);
  });

  it("does not pass a payment it could not see", () => {
    expect(kinds(check(rfq("paid", "a"), bids, bonds, clean, soon, false))).toEqual(["incomplete"]);
  });

  it("finds a cancellation after the prices could be read", () => {
    expect(kinds(check(rfq("cancelled"), bids, bonds, clean, soon))).toEqual(["fraud", "cancelled-after-close"]);
  });

  describe("that expired after the prices could be read", () => {
    const expired: Decision = { ...clean, outcome: "expired" };
    const lapsed = (a: boolean | null, b: boolean | null, ceiling: bigint | null = null): Lapse => ({ approved: new Map([["a", a], ["b", b]]), ceiling });
    const end = (lapse: Lapse, { opened = bids, hasCeiling = false, decision = expired }: { opened?: OpenedBid[]; hasCeiling?: boolean; decision?: Decision | null } = {}) =>
      kinds(check({ ...rfq(decision ? "void" : "closed"), hasCeiling }, opened, bonds, decision, soon, false, lapse));
    const fraud = ["fraud", "expired-with-valid-bids"];

    it("is fraud with one valid bid, whether or not the contract was told", () => {
      expect(end(lapsed(true, true))).toEqual(fraud);
      expect(end(lapsed(true, true), { opened: [bid("a", 5n, "invalid"), bid("b", 7n)] })).toEqual(fraud);
      expect(end(lapsed(true, true), { decision: null })).toEqual(fraud);
    });

    it("passes without a valid bid the buyer could award", () => {
      expect(end(lapsed(true, true), { opened: [bid("a", 5n, "invalid"), bid("b", 7n, "invalid")] })).toEqual(["pass"]);
      expect(end(lapsed(false, false))).toEqual(["pass"]);
      expect(end(lapsed(true, true), { opened: [] })).toEqual(["pass"]);
    });

    it("only counts the bids within the ceiling", () => {
      expect(end(lapsed(true, true, 4n), { hasCeiling: true })).toEqual(["pass"]);
      expect(end(lapsed(true, true, 5n), { hasCeiling: true })).toEqual(fraud);
      // The only bid that fits is from a supplier that had been removed
      expect(end(lapsed(false, true, 5n), { hasCeiling: true })).toEqual(["pass"]);
    });

    it("accuses nobody on what it cannot read", () => {
      expect(end(lapsed(true, true), { hasCeiling: true })).toEqual(["incomplete"]);
      expect(end(lapsed(null, null))).toEqual(["incomplete"]);
      expect(end(lapsed(null, true))).toEqual(fraud);
    });

    it("is told from an RFQ that closed with proof that nothing fitted", () => {
      expect(kinds(check({ ...rfq("void"), hasCeiling: true }, bids, bonds, { ...clean, outcome: "void" }, soon))).toEqual(["pass"]);
    });

    it("starts when the contract stops taking an award", () => {
      const end = closesAt.getTime() + 7 * 24 * 3600_000;
      for (const phase of ["opening", "closed"] as const) {
        expect(hasLapsed(rfq(phase), null, new Date(end - 1))).toBe(false);
        expect(hasLapsed(rfq(phase), null, new Date(end))).toBe(true);
      }
      for (const phase of ["awarded", "paid", "void", "cancelled"] as const) expect(hasLapsed(rfq(phase), clean, new Date(end))).toBe(false);
    });
  });

  it("never passes an RFQ whose decision it could not read", () => {
    expect(kinds(check(rfq("paid", "a"), bids, bonds, null, soon))).toEqual(["incomplete"]);
    expect(kinds(check(rfq("closed"), bids, bonds, null, soon))).toEqual(["undecided"]);
  });
});

describe("rulingMessage", () => {
  it("covers the contract, the RFQ, the supplier and the answer", () => {
    const supplier = "ab".repeat(32);
    const contract = toHex(Uint8Array.from(Address.fromString(testnet.rfqContract).toScVal().toXdr()));
    const domain = toHex(new TextEncoder().encode("terna-rfq/ruling/v1"));
    expect(toHex(rulingMessage(testnet.rfqContract, 258, supplier, true))).toBe(`${domain}${contract}0000000000000102${supplier}01`);
    expect(toHex(rulingMessage(testnet.rfqContract, 258, supplier, false)).endsWith("00")).toBe(true);
  });
});
