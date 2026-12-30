import type { Decision, Finding } from "./audit.ts";
import { digest, RECORD_FORMAT, REPORT_FORMAT, type AwardProof } from "./audit-report.ts";
import { askTwo, WitnessError } from "./nodes.ts";
import type { Network } from "./network.ts";
import type { BidStanding } from "./open-bids.ts";
import type { RfqReader } from "./rfq.ts";

/** What the public record of an audit says. The confidential report says it too, with the prices. */
export interface AuditRecord {
  rfq: number;
  buyer: string;
  quoteDeadline: string;
  decision: { outcome: Decision["outcome"]; transaction: string; at: string };
  awardProof: AwardProof | null;
  winner: string | null;
  quotes: { supplier: string; name: string | null; commitment: string; standing: BidStanding; markedInvalid: boolean }[];
  payment: { transaction: string; at: string; throughContract: boolean } | null;
  findings: Finding[];
  verdict: "PASS" | "FRAUD DETECTED";
}

export type RecordCheck =
  | { state: "not-a-record" }
  | { state: "other-contract" }
  /** The auditor has signed nothing about this RFQ. */
  | { state: "unsigned"; rfq: number }
  /** Not the file the auditor signed last. Nothing in it can be believed. */
  | { state: "changed"; rfq: number; hash: string; signed: string }
  | { state: "authentic"; confidential: boolean; hash: string; record: AuditRecord };

/** The JSON object in `file`, or null. */
export function parseFile(file: Uint8Array): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(file));
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Whether `file` is, byte for byte, the last record or report the auditor signed for its RFQ. The contract only keeps
 * a hash that came with the auditor's signature, and two nodes have to agree on it.
 */
export async function checkRecord(
  network: Pick<Network, "passphrase" | "rfqContract">,
  { nodes }: { nodes: Pick<RfqReader, "anchored">[] },
  file: Uint8Array<ArrayBuffer>,
): Promise<RecordCheck> {
  const content = parseFile(file);
  const confidential = content?.format === REPORT_FORMAT;
  if (!content || (!confidential && content.format !== RECORD_FORMAT)) return { state: "not-a-record" };
  if (content.contract !== network.rfqContract || content.network !== network.passphrase) return { state: "other-contract" };
  const { rfq } = content;
  if (typeof rfq !== "number" || !Number.isSafeInteger(rfq) || rfq < 1) return { state: "not-a-record" };

  const [hash, answers] = await Promise.all([digest(file), askTwo(nodes, (node) => node.anchored(rfq))]);
  const [signed, other] = answers.map((last) => (confidential ? last?.reportHash : last?.recordHash));
  if (signed !== other) throw new WitnessError();
  if (signed === undefined) return { state: "unsigned", rfq };
  if (signed !== hash) return { state: "changed", rfq, hash, signed };
  return { state: "authentic", confidential, hash, record: content as unknown as AuditRecord };
}
