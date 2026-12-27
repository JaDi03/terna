import { Address } from "@stellar/stellar-sdk";
import { auditorEncryptionSeed } from "./auditor-key.ts";
import { auditRfq, readDecision, type AuditResult, type Decision } from "./audit.ts";
import { openCeiling, type Ceiling } from "./ceiling.ts";
import { closeSignature } from "./drand.ts";
import { fromHex, toHex } from "./hex.ts";
import { History } from "./history.ts";
import { hasLapsed, readLapse } from "./lapse.ts";
import type { Network } from "./network.ts";
import { knowsPayment, readPayment, type PoolPayment } from "./pool-view.ts";
import type { RfqReader, RfqView } from "./rfq.ts";
import { rulingEnds } from "./settle.ts";

const encoder = new TextEncoder();
const ANCHOR_DOMAIN = encoder.encode("terna-rfq/anchor/v1");

/** What the auditor signs to anchor its `seq`-th pair of files; the same bytes as the contract's `anchor_message`. */
export function anchorMessage(contract: string, rfqId: number, seq: number, files: Pick<AuditFiles, "reportHash" | "recordHash">): Uint8Array<ArrayBuffer> {
  const numbers = new DataView(new ArrayBuffer(12));
  numbers.setBigUint64(0, BigInt(rfqId));
  numbers.setUint32(8, seq);
  const address = Uint8Array.from(Address.fromString(contract).toScVal().toXdr());
  const parts = [ANCHOR_DOMAIN, address, new Uint8Array(numbers.buffer), fromHex(files.reportHash), fromHex(files.recordHash)];
  return Uint8Array.from(parts.flatMap((part) => [...part]));
}

export const REPORT_FORMAT = "terna-audit-report/v1";
export const RECORD_FORMAT = "terna-public-record/v1";

export interface AuditFiles {
  /** Confidential: every price and what proves it against the chain. */
  report: string;
  /** Public: the same without prices or amounts. */
  record: string;
  reportHash: string;
  recordHash: string;
}

export interface FullAudit {
  rfq: RfqView;
  result: AuditResult;
  payment: PoolPayment | null;
  /** The buyer's maximum, or null when it set none, it is still sealed or it does not open. */
  ceiling: Ceiling | null;
  names: Map<string, string>;
  /** Null while the verdict can still change on its own: something is undecided, unpaid or waiting for a ruling. */
  files: AuditFiles | null;
  /** Whether part of this rests on the copy Terna's server keeps, because the network has forgotten it. */
  copied: boolean;
}

type Reader = Pick<RfqReader, "rfq" | "bids" | "ceiling" | "supplierName" | "approvedSuppliers">;

/**
 * Audits an RFQ from the chain: two people with the view key get the same files, byte for byte. The network
 * remembers its events for about 7 days, and after that they come from the copy at `archiveUrl`, if there is one.
 */
export async function auditFromChain(
  network: Network,
  reader: Reader,
  viewKey: string,
  rfqId: number,
  now = new Date(),
): Promise<FullAudit> {
  const [found, bids, seed] = await Promise.all([reader.rfq(rfqId), reader.bids(rfqId), auditorEncryptionSeed(viewKey)]);
  const winning = bids.find(({ supplier }) => supplier === found.winner);
  const history = new History(network);
  const [decision, payment, names] = await Promise.all([
    readDecision(history, found, bids),
    winning ? readPayment(history, viewKey, BigInt(winning.commitment), found.closesAt) : null,
    Promise.all(bids.map(async ({ supplier }) => [supplier, await reader.supplierName(supplier)] as const)),
  ]);
  const lapsed = hasLapsed(found, decision, now);
  // The buyer could open the bids with drand's signature even if nobody gave it to the contract
  const missing = lapsed && !found.drandSignature && bids.length > 0;
  const rfq = missing ? { ...found, drandSignature: toHex(await closeSignature(found.drandRound)) } : found;
  const sealed = rfq.hasCeiling && rfq.drandSignature ? await reader.ceiling(rfqId) : null;
  // A maximum its buyer sealed wrong is not a network failure: the audit goes on and says it does not open
  const ceiling = sealed && (await openCeiling(network.rfqContract, rfq, sealed, seed).catch(() => null));
  const lapse = lapsed ? await readLapse(history, reader, found, bids, ceiling?.amount ?? null) : null;
  const known = payment !== null || !winning || (await knowsPayment(history, BigInt(winning.commitment), rfq.closesAt));
  const paid = payment !== null || (known ? false : null);
  const result = await auditRfq(network, rfq, bids, decision, seed, paid, lapse, now);
  const waiting = result.bids.some(({ bond }) => bond === "Invalid") && now < rulingEnds(rfq);
  const final = decision !== null && !waiting && (result.verdict === "pass" || result.verdict === "fraud");
  const approved = new Map(names.flatMap(([id, name]) => (name === null ? [] : [[id, name] as const])));
  const files = final ? await writeFiles(network, { rfq, result, payment, ceiling, names: approved }, decision) : null;
  return { rfq, result, payment, ceiling, names: approved, files, copied: history.copied };
}

export interface AwardProof {
  proves: "winner-is-lowest" | "winner-is-lowest-within-maximum" | "none-within-maximum";
  /** The suppliers whose quotes it compares. */
  among: string[];
  verifier: string;
  transaction: string;
}

/** The proof the RFQ contract checked before it accepted the decision, or null when that decision needs none. */
function awardProof(
  { awardVerifier }: Pick<Network, "awardVerifier">,
  rfq: RfqView,
  bids: AuditResult["bids"],
  decision: Decision,
): AwardProof | null {
  // Counted by the contract: an invalid quote that nobody marked is among them
  const among = bids.map(({ supplier }) => supplier).filter((id) => !decision.invalid.includes(id) && !decision.removed.includes(id));
  const awarded = decision.outcome === "awarded";
  if (!awarded && (decision.outcome !== "void" || among.length === 0)) return null;
  const proves = !awarded ? "none-within-maximum" : rfq.hasCeiling ? "winner-is-lowest-within-maximum" : "winner-is-lowest";
  return { proves, among, verifier: awardVerifier, transaction: decision.transaction };
}

export const digest = async (file: Uint8Array<ArrayBuffer>): Promise<string> => toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", file)));

export async function writeFiles(
  network: Pick<Network, "passphrase" | "rfqContract" | "awardVerifier">,
  { rfq, result, payment, ceiling, names }: Omit<FullAudit, "files" | "copied">,
  decision: Decision,
): Promise<AuditFiles> {
  const write = (confidential: boolean): string => {
    const secret = (fields: Record<string, string | null>) => (confidential ? fields : {});
    // The order of the fields is part of the format: another order is another hash
    const file = {
      format: confidential ? REPORT_FORMAT : RECORD_FORMAT,
      network: network.passphrase,
      contract: network.rfqContract,
      rfq: rfq.id,
      buyer: rfq.buyer,
      quoteDeadline: rfq.closesAt.toISOString(),
      requestHash: rfq.requestHash,
      drandRound: rfq.drandRound.toString(),
      drandSignature: rfq.drandSignature,
      decision: { outcome: decision.outcome, transaction: decision.transaction, at: decision.at.toISOString() },
      awardProof: awardProof(network, rfq, result.bids, decision),
      ...(rfq.hasCeiling && {
        maximum: { set: true, ...secret({ amount: ceiling?.amount.toString() ?? null, salt: ceiling?.salt.toString() ?? null }) },
      }),
      winner: rfq.winner,
      quotes: result.bids.map((bid) => ({
        supplier: bid.supplier,
        name: names.get(bid.supplier) ?? null,
        commitment: `0x${bid.commitment.toString(16).padStart(64, "0")}`,
        standing: bid.standing,
        markedInvalid: bid.marked,
        // With these three anyone can make the commitment again. The blinding also keeps the hash of the
        // report from being matched by trying prices
        ...secret({
          price: bid.secret?.price.toString() ?? null,
          noteKey: bid.secret?.noteKey.toString() ?? null,
          blinding: bid.secret?.blinding.toString() ?? null,
        }),
      })),
      payment: payment && {
        transaction: payment.transaction,
        at: payment.at.toISOString(),
        throughContract: rfq.phase === "paid",
        ...secret({ amount: payment.amount.toString(), noteKey: payment.noteKey.toString() }),
      },
      findings: result.findings,
      verdict: result.verdict === "pass" ? "PASS" : "FRAUD DETECTED",
    };
    return `${JSON.stringify(file, null, 2)}\n`;
  };
  const [report, record] = [write(true), write(false)];
  const [reportHash, recordHash] = await Promise.all([report, record].map((text) => digest(encoder.encode(text)))) as [string, string];
  return { report, record, reportHash, recordHash };
}
