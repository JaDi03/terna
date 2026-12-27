import { Address, nativeToScVal, scValToNative } from "@stellar/stellar-sdk";
import { fromHex, toHex } from "./hex.ts";
import type { History } from "./history.ts";
import type { Lapse } from "./lapse.ts";
import type { Network } from "./network.ts";
import { lowestBids, openBids, type OpenedBid } from "./open-bids.ts";
import type { BidView, RfqView } from "./rfq.ts";
import { rulingEnds } from "./settle.ts";

const RULING_DOMAIN = new TextEncoder().encode("terna-rfq/ruling/v1");

/** What the auditor signs to rule on a mark; the same bytes as the contract's `ruling_message`. */
export function rulingMessage(contract: string, rfqId: number, supplier: string, upheld: boolean): Uint8Array<ArrayBuffer> {
  const id = new Uint8Array(8);
  new DataView(id.buffer).setBigUint64(0, BigInt(rfqId));
  const address = Uint8Array.from(Address.fromString(contract).toScVal().toXdr());
  return Uint8Array.from([...RULING_DOMAIN, ...address, ...id, ...fromHex(supplier), upheld ? 1 : 0]);
}

/** How the RFQ ended, as the contract announced it. `expired`: nobody decided in time. */
export interface Decision {
  outcome: "awarded" | "void" | "cancelled" | "expired";
  invalid: string[];
  /** Bidders that did not count because the operator had removed them. */
  removed: string[];
  cancelledAfterClose: boolean;
  transaction: string;
  at: Date;
}

export type FindingKind = "false-mark" | "unmarked-invalid" | "not-lowest" | "unpaid" | "cancelled-after-close" | "expired-with-valid-bids";

export interface Finding {
  kind: FindingKind;
  /** The bid it is about, when it is about one. */
  supplier: string | null;
}

/**
 * `undecided`: the buyer has not decided. `unpaid`: awarded, and still on time to pay.
 * `incomplete`: something the verdict depends on can no longer be read, so nothing can be certified.
 */
export type Verdict = "pass" | "fraud" | "undecided" | "unpaid" | "incomplete";

export interface AuditedBid extends OpenedBid {
  marked: boolean;
  bond: BidView["bond"];
}

export interface AuditResult {
  verdict: Verdict;
  findings: Finding[];
  bids: AuditedBid[];
}

const MARKED: BidView["bond"][] = ["Invalid", "Confirmed", "Slashed"];

/** Opens every bid again and checks what the buyer did with them. */
export async function auditRfq(
  network: Network,
  rfq: RfqView,
  bids: BidView[],
  decision: Decision | null,
  seed: Uint8Array<ArrayBuffer>,
  /** Whether the winner's note is in the pool, whoever sent it there; null when nobody can tell any more. */
  paid: boolean | null,
  /** Only for an RFQ that ran out of time without a decision. */
  lapse: Lapse | null,
  now = new Date(),
): Promise<AuditResult> {
  if (!rfq.drandSignature) {
    if (lapse && bids.length > 0) throw new Error("the bids of an expired RFQ have to be opened");
    const late = rfq.phase === "cancelled" && decision?.cancelledAfterClose;
    const open = !lapse && (rfq.phase === "open" || rfq.phase === "opening");
    const verdict = late ? "fraud" : open ? "undecided" : decision || lapse ? "pass" : "incomplete";
    return { verdict, findings: late ? [{ kind: "cancelled-after-close", supplier: null }] : [], bids: [] };
  }
  // Whether a supplier is approved today says nothing about its envelope
  const opened = await openBids(network, rfq, bids, bids.map(({ supplier }) => supplier), seed);
  return judge(rfq, opened, bids, decision, paid, lapse, now);
}

export function judge(
  rfq: Pick<RfqView, "phase" | "winner" | "closesAt" | "hasCeiling">,
  opened: OpenedBid[],
  bids: Pick<BidView, "supplier" | "bond">[],
  decision: Decision | null,
  paid: boolean | null,
  lapse: Lapse | null,
  now: Date,
): AuditResult {
  const audited = opened.map((bid) => {
    const bond = bids.find(({ supplier }) => supplier === bid.supplier)?.bond ?? "Held";
    const removed = decision?.removed.includes(bid.supplier) === true || lapse?.approved.get(bid.supplier) === false;
    const marked = MARKED.includes(bond) || (decision?.invalid.includes(bid.supplier) ?? false);
    return { ...bid, standing: removed && bid.standing === "valid" ? "removed" : bid.standing, bond, marked } as const;
  });
  const findings: Finding[] = [];
  const awarded = rfq.phase === "awarded" || rfq.phase === "paid";
  for (const { supplier, standing, marked } of audited) {
    if (marked && standing !== "invalid") findings.push({ kind: "false-mark", supplier });
    if (awarded && !marked && standing === "invalid" && decision && !decision.removed.includes(supplier)) {
      findings.push({ kind: "unmarked-invalid", supplier });
    }
  }
  // A lower bid left out by a false mark is already reported as such
  const counted = audited.filter(({ marked }) => !marked);
  if (awarded && rfq.winner && decision && !lowestBids(counted).includes(rfq.winner)) {
    findings.push({ kind: "not-lowest", supplier: rfq.winner });
  }
  if (rfq.phase === "cancelled") findings.push({ kind: "cancelled-after-close", supplier: null });
  const awardable = lapse ? audited.filter(({ standing }) => standing === "valid").map((bid) => couldWin(bid, rfq, lapse)) : [];
  if (awardable.includes(true)) findings.push({ kind: "expired-with-valid-bids", supplier: null });
  const overdue = rfq.phase === "awarded" && !paid && now >= rulingEnds(rfq);
  if (overdue && paid === false) findings.push({ kind: "unpaid", supplier: rfq.winner });

  let verdict: Verdict = "pass";
  if (findings.length > 0) verdict = "fraud";
  else if (lapse) verdict = awardable.includes(null) ? "incomplete" : "pass";
  else if (rfq.phase === "closed") verdict = "undecided";
  else if (!decision || overdue || (rfq.phase === "paid" && !paid)) verdict = "incomplete";
  else if (rfq.phase === "awarded" && !paid) verdict = "unpaid";
  return { verdict, findings, bids: audited };
}

/** Whether the buyer could have awarded this valid bid; null when it cannot be told. */
function couldWin({ supplier, secret }: OpenedBid, rfq: Pick<RfqView, "hasCeiling">, { approved, ceiling }: Lapse): boolean | null {
  if (rfq.hasCeiling && ceiling !== null && secret && secret.price > ceiling) return false;
  return rfq.hasCeiling && ceiling === null ? null : (approved.get(supplier) ?? null);
}

/** What the contract announced for each way an RFQ can have ended. */
const OUTCOMES = {
  awarded: ["rfq_awarded", "awarded"],
  paid: ["rfq_awarded", "awarded"],
  void: ["rfq_void", "void"],
  cancelled: ["rfq_cancelled", "cancelled"],
} as const;

/**
 * How the RFQ was decided, or null when it was not or nobody remembers it any more. A decision the contract could
 * not have taken, given what it says today, does not count either.
 */
export async function readDecision(
  history: History,
  rfq: Pick<RfqView, "id" | "phase" | "closesAt" | "winner">,
  bids: Pick<BidView, "supplier" | "bond">[],
): Promise<Decision | null> {
  if (rfq.phase === "open" || rfq.phase === "opening" || rfq.phase === "closed") return null;
  const id = nativeToScVal(BigInt(rfq.id), { type: "u64" });
  const [name, outcome] = OUTCOMES[rfq.phase];
  // Only a cancellation can come before the deadline, at any time
  const since = rfq.phase === "cancelled" ? new Date(0) : rfq.closesAt;
  const event = await history.once(history.network.rfqContract, name, id, since);
  if (!event) return null;
  const { winner, invalid: marks, delisted, after_close: late, expired } = scValToNative(event.value) as {
    winner?: Uint8Array;
    invalid?: Uint8Array[];
    delisted?: Uint8Array[];
    after_close?: boolean;
    expired?: boolean;
  };
  const [invalid, removed] = [marks, delisted].map((ids) => (ids ?? []).map(toHex)) as [string[], string[]];
  const won = winner ? toHex(winner) : null;
  if (won !== rfq.winner || (won !== null && [...invalid, ...removed].includes(won))) return null;
  // A mark the auditor rejects leaves the deposit as if there had been none, so the other way round proves nothing
  if (bids.some(({ supplier, bond }) => MARKED.includes(bond) && !invalid.includes(supplier))) return null;
  return {
    outcome: expired ? "expired" : outcome,
    invalid,
    removed,
    cancelledAfterClose: late === true,
    transaction: event.txHash,
    at: new Date(event.ledgerClosedAt),
  };
}
