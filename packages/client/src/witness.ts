import { toHex } from "./hex.ts";
import { askTwo, WitnessError } from "./nodes.ts";
import type { BidView, RfqReader, RfqView } from "./rfq.ts";

type Nodes = Pick<RfqReader, "nodes">;

/** What never changes in an RFQ once it is created. */
const fixedRfq = (rfq: RfqView): string =>
  JSON.stringify([
    rfq.id,
    rfq.buyer,
    rfq.buyerEncryptionKey,
    rfq.requestHash,
    rfq.closesAt.getTime(),
    rfq.drandRound.toString(),
    rfq.bond.toString(),
    rfq.hasCeiling,
    rfq.invited,
  ]);

const fixedBids = (bids: BidView[]): string =>
  JSON.stringify(bids.map(({ supplier, commitment, envelope }) => [supplier, commitment, toHex(envelope)]).sort());

/** The RFQ, once two nodes agree on it and it is the one the person has on screen. */
export async function agreedRfq({ nodes }: Nodes, seen: RfqView): Promise<RfqView> {
  const [rfq, other] = await askTwo(nodes, (node) => node.rfq(seen.id));
  if (fixedRfq(rfq) !== fixedRfq(other) || fixedRfq(rfq) !== fixedRfq(seen)) throw new WitnessError();
  return rfq;
}

/**
 * An RFQ whose deadline passed, its winner and its bids, once two nodes agree on them. The contract cannot
 * tell a valid envelope from a damaged one, and the pool takes a payment to anyone, so no mark, ruling or
 * payment rests on what a single node says.
 */
export async function agreedBids({ nodes }: Nodes, id: number): Promise<{ rfq: RfqView; bids: BidView[] }> {
  const [[rfq, bids], [otherRfq, otherBids]] = await askTwo(nodes, (node) => Promise.all([node.rfq(id), node.bids(id)]));
  if (rfq.winner !== otherRfq.winner || rfq.phase !== otherRfq.phase) throw new WitnessError();
  if (fixedRfq(rfq) !== fixedRfq(otherRfq) || fixedBids(bids) !== fixedBids(otherBids)) throw new WitnessError();
  return { rfq, bids };
}
