import { nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";
import type { Decision } from "./audit.ts";
import { eventsSince, remembersSince } from "./events.ts";
import { fromHex } from "./hex.ts";
import type { Network } from "./network.ts";
import type { BidView, RfqReader, RfqView } from "./rfq.ts";

/** From the bid deadline, how long the contract lets the buyer award. */
const AWARD_WINDOW_MS = 7 * 24 * 3600 * 1000;
/** More changes to one supplier than an operator makes in the days the RPC remembers. */
const MOST_CHANGES = 100;

/** What tells whether a buyer that let its RFQ expire had a bid it could have awarded. */
export interface Lapse {
  /** By supplier, whether it was approved when time ran out; null when nobody can tell any more. */
  approved: Map<string, boolean | null>;
  /** Null when the RFQ has a sealed ceiling that could not be read. */
  ceiling: bigint | null;
}

export const awardEnds = (rfq: Pick<RfqView, "closesAt">): Date => new Date(rfq.closesAt.getTime() + AWARD_WINDOW_MS);

/** Whether time to award ran out without a decision, also when nobody has told the contract yet. */
export const hasLapsed = (rfq: Pick<RfqView, "phase" | "closesAt">, decision: Decision | null, now: Date): boolean =>
  decision?.outcome === "expired" || ((rfq.phase === "opening" || rfq.phase === "closed") && now >= awardEnds(rfq));

async function wasApproved(network: Network, supplier: string, approvedNow: boolean, rfq: Pick<RfqView, "closesAt">): Promise<boolean | null> {
  const end = awardEnds(rfq);
  const id = nativeToScVal(Buffer.from(fromHex(supplier)));
  const topics = ["supplier_added", "supplier_removed"].map((name) => [xdr.ScVal.scvSymbol(name), id]);
  const changes = await eventsSince(network, network.rfqContract, topics, rfq.closesAt, MOST_CHANGES);
  const last = changes.filter(({ ledgerClosedAt }) => Date.parse(ledgerClosedAt) < end.getTime()).at(-1);
  if (last?.topic[0]) return scValToNative(last.topic[0]) === "supplier_added";
  // A later change does not tell what came before it: adding also renames, and removing can be repeated
  if (changes.length > 0 || !(await remembersSince(network, end))) return null;
  return approvedNow;
}

export async function readLapse(
  network: Network,
  reader: Pick<RfqReader, "approvedSuppliers">,
  rfq: Pick<RfqView, "closesAt">,
  bids: Pick<BidView, "supplier">[],
  ceiling: bigint | null = null,
): Promise<Lapse> {
  const now = await reader.approvedSuppliers();
  const approved = await Promise.all(
    bids.map(async ({ supplier }) => [supplier, await wasApproved(network, supplier, now.includes(supplier), rfq)] as const),
  );
  return { approved: new Map(approved), ceiling };
}
