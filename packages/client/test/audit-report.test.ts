import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";
import { describe, expect, it, vi } from "vitest";
import deployment from "../../../deployments/testnet/rfq.json" with { type: "json" };
import { anchorMessage, writeFiles } from "../src/audit-report.ts";
import { readDecision, type AuditResult, type Decision } from "../src/audit.ts";
import * as events from "../src/events.ts";
import { fromHex, toHex } from "../src/hex.ts";
import { History } from "../src/history.ts";
import { testnet } from "../src/network.ts";
import { noteCommitment } from "../src/poseidon2.ts";
import type { RfqView } from "../src/rfq.ts";

const at = new Date("2026-01-02T00:00:00Z");
const supplier = "aa".repeat(32);
const secret = { price: 1_234_567_890n, noteKey: 777_001n, blinding: 888_002n, noteEncryptionKey: new Uint8Array(1) };
const commitment = noteCommitment(secret.price, secret.noteKey, secret.blinding);
const rfq = {
  id: 3, phase: "paid", closesAt: at, drandRound: 5n, drandSignature: "ab", buyer: "bb".repeat(32), winner: supplier, requestHash: "cc".repeat(32),
} as RfqView;
const result: AuditResult = {
  verdict: "pass",
  findings: [],
  bids: [{ supplier, commitment, standing: "valid", secret, marked: false, bond: "Held" }],
};
const decision: Decision = { outcome: "awarded", invalid: [], removed: [], cancelledAfterClose: false, transaction: "award-tx", at };
const payment = { amount: secret.price, noteKey: secret.noteKey, blinding: secret.blinding, transaction: "pay-tx", at };
const write = (change: Partial<AuditResult> = {}) =>
  writeFiles(testnet, { rfq, result: { ...result, ...change }, payment, ceiling: null, names: new Map([[supplier, "Acme"]]) }, decision);

describe("the auditor's files", () => {
  it("keep every price, amount and key out of the public record", async () => {
    const { report, record } = await write();
    for (const value of [secret.price, secret.noteKey, secret.blinding]) {
      expect(report).toContain(value.toString());
      expect(record).not.toContain(value.toString());
    }
    expect(record).toContain("Acme");
    expect(record).toContain('"verdict": "PASS"');
  });

  it("let the reader of the report make the commitment again", async () => {
    const [bid] = (JSON.parse((await write()).report) as { quotes: Record<"price" | "noteKey" | "blinding" | "commitment", string>[] }).quotes;
    if (!bid) throw new Error("no bid");
    expect(noteCommitment(BigInt(bid.price), BigInt(bid.noteKey), BigInt(bid.blinding))).toBe(BigInt(bid.commitment));
  });

  it("are the same for the same audit, whatever happened to the deposits since", async () => {
    const later = result.bids.map((bid) => ({ ...bid, bond: "Refunded" as const }));
    expect(await write({ bids: later })).toEqual(await write());
    const { reportHash, recordHash } = await write({ verdict: "fraud" });
    expect(reportHash).not.toBe((await write()).reportHash);
    expect(recordHash).not.toBe((await write()).recordHash);
  });

  it("tell the public that there was a maximum, and only the auditor how much", async () => {
    const ceiling = { amount: 2_345_678_901n, salt: 999_003n };
    const audit = { rfq: { ...rfq, hasCeiling: true }, result, payment, ceiling, names: new Map<string, string>() };
    const { report, record } = await writeFiles(testnet, audit, decision);
    expect((JSON.parse(report) as { maximum: unknown }).maximum).toEqual({ set: true, amount: "2345678901", salt: "999003" });
    expect((JSON.parse(record) as { maximum: unknown }).maximum).toEqual({ set: true });
    // An RFQ without one keeps the file, and so the hash, it was recorded with
    expect((await write()).report).not.toContain("maximum");
  });

  describe("name the award proof", () => {
    const [low, marked, removed, broken, gone] = ["a1", "a2", "a3", "a4", "a5"].map((id) => id.repeat(32)) as [string, string, string, string, string];
    const quote = (id: string, change: Partial<AuditResult["bids"][number]> = {}) =>
      ({ supplier: id, commitment, standing: "valid", secret, marked: false, bond: "Held", ...change }) as const;
    const unopened = { standing: "invalid", secret: null } as const;
    // `gone` was removed from the supplier list and its envelope does not open either
    const all = [quote(low), quote(marked, { marked: true }), quote(removed, { standing: "removed" }), quote(broken, unopened), quote(gone, unopened)];
    const proofIn = async (change: Partial<Decision>, { hasCeiling = false, bids = all } = {}) => {
      const audit = { rfq: { ...rfq, hasCeiling }, result: { ...result, bids }, payment: null, ceiling: null, names: new Map<string, string>() };
      const { report, record } = await writeFiles(testnet, audit, { ...decision, invalid: [marked], removed: [removed, gone], ...change });
      const [inReport, inRecord] = [report, record].map((text) => (JSON.parse(text) as { awardProof: unknown }).awardProof);
      expect(inRecord).toEqual(inReport);
      return inRecord;
    };
    const proof = { verifier: deployment.config.award_verifier, transaction: "award-tx" };

    it("with the quotes the contract counted, not the ones the auditor finds valid", async () => {
      expect(await proofIn({})).toEqual({ proves: "winner-is-lowest", among: [low, broken], ...proof });
    });

    it("leaving out whoever the contract's own event leaves out", async () => {
      const ids = (list: string[]) => list.map((id) => Buffer.from(fromHex(id)));
      const value = nativeToScVal(
        { delisted: ids([removed, gone]), invalid: ids([marked]), winner: ids([low])[0] },
        { type: { delisted: ["symbol"], invalid: ["symbol"], winner: ["symbol"] } },
      );
      const topic = [xdr.ScVal.scvSymbol("rfq_awarded"), nativeToScVal(3n, { type: "u64" })];
      const event = { topic, value, txHash: "tx", ledgerClosedAt: at.toISOString() } as Awaited<ReturnType<typeof events.firstEvent>>;
      vi.spyOn(events, "firstEvent").mockResolvedValueOnce(event);
      const read = await readDecision(new History(testnet), { ...rfq, winner: low }, []);
      if (!read) throw new Error("no decision");
      expect(await proofIn(read)).toEqual({ ...proof, proves: "winner-is-lowest", among: [low, broken], transaction: "tx" });
    });

    it("saying whether it also covers the maximum price", async () => {
      expect(await proofIn({}, { hasCeiling: true })).toMatchObject({ proves: "winner-is-lowest-within-maximum" });
      const nothingFits = await proofIn({ outcome: "void" }, { hasCeiling: true });
      expect(nothingFits).toEqual({ proves: "none-within-maximum", among: [low, broken], ...proof });
    });

    it("only when the contract checked one", async () => {
      expect(await proofIn({ outcome: "void" }, { bids: [quote(marked, { marked: true }), quote(removed, { standing: "removed" })] })).toBeNull();
      expect(await proofIn({ outcome: "void" }, { bids: [] })).toBeNull();
      expect(await proofIn({ outcome: "expired" })).toBeNull();
      expect(await proofIn({ outcome: "cancelled" })).toBeNull();
    });
  });

  it("rest on no decision the contract could not have taken", async () => {
    const [won, other] = [supplier, "dd".repeat(32)];
    const ids = (list: string[]) => list.map((id) => Buffer.from(fromHex(id)));
    const read = async (winner: string, invalid: string[], delisted: string[], bond: "Held" | "Invalid" = "Held") => {
      const value = nativeToScVal(
        { delisted: ids(delisted), invalid: ids(invalid), winner: ids([winner])[0] },
        { type: { delisted: ["symbol"], invalid: ["symbol"], winner: ["symbol"] } },
      );
      const event = { value, txHash: "tx", ledgerClosedAt: at.toISOString() } as Awaited<ReturnType<typeof events.firstEvent>>;
      vi.spyOn(events, "firstEvent").mockResolvedValueOnce(event);
      return readDecision(new History(testnet), rfq, [{ supplier: won, bond: "Held" }, { supplier: other, bond }]);
    };
    expect(await read(won, [], [])).not.toBeNull();
    expect(await read(won, [other], [], "Invalid")).toMatchObject({ invalid: [other] });
    // The auditor rejected that mark, so the deposit is held again. The false mark has to stay in the audit
    expect(await read(won, [other], [])).toMatchObject({ invalid: [other] });
    expect(await read(other, [], [])).toBeNull();
    expect(await read(won, [won], [])).toBeNull();
    expect(await read(won, [], [won])).toBeNull();
    expect(await read(won, [], [], "Invalid")).toBeNull();
  });

  it("are signed with their number, so an old signature does not count again", async () => {
    const files = { reportHash: "11".repeat(32), recordHash: "22".repeat(32) };
    const message = toHex(anchorMessage(testnet.rfqContract, 258, 2, files));
    expect(message.endsWith(`000000000000010200000002${files.reportHash}${files.recordHash}`)).toBe(true);
    await Promise.resolve();
  });
});
