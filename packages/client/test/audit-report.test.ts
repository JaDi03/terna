import { describe, expect, it } from "vitest";
import { anchorMessage, writeFiles } from "../src/audit-report.ts";
import type { AuditResult, Decision } from "../src/audit.ts";
import { toHex } from "../src/hex.ts";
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
  writeFiles(testnet, { rfq, result: { ...result, ...change }, payment, names: new Map([[supplier, "Acme"]]) }, decision);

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

  it("are signed with their number, so an old signature does not count again", async () => {
    const files = { reportHash: "11".repeat(32), recordHash: "22".repeat(32) };
    const message = toHex(anchorMessage(testnet.rfqContract, 258, 2, files));
    expect(message.endsWith(`000000000000010200000002${files.reportHash}${files.recordHash}`)).toBe(true);
    await Promise.resolve();
  });
});
