import { toHex } from "./hex.ts";
import type { BidView, RfqReader, RfqView } from "./rfq.ts";

/** Two Stellar nodes did not say the same, or no second one answered. */
export class WitnessError extends Error {
  constructor() {
    super("a second node did not confirm what the first one says");
  }
}

type Witnessed = Pick<RfqReader, "witnesses">;

/** The answer of the first of the other nodes that gives one. */
export async function askWitness<T>({ witnesses }: Witnessed, ask: (witness: RfqReader) => Promise<T>): Promise<T> {
  for (const witness of witnesses) {
    try {
      return await ask(witness);
    } catch {
      // The next one may answer
    }
  }
  throw new WitnessError();
}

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
export async function agreedRfq(reader: Pick<RfqReader, "rfq"> & Witnessed, seen: RfqView): Promise<RfqView> {
  const [rfq, other] = await Promise.all([reader.rfq(seen.id), askWitness(reader, (witness) => witness.rfq(seen.id))]);
  if (fixedRfq(rfq) !== fixedRfq(other) || fixedRfq(rfq) !== fixedRfq(seen)) throw new WitnessError();
  return rfq;
}

/**
 * An RFQ whose deadline passed, its winner and its bids, once two nodes agree on them. The contract cannot
 * tell a valid envelope from a damaged one, and the pool takes a payment to anyone, so no mark, ruling or
 * payment rests on what a single node says.
 */
export async function agreedBids(
  reader: Pick<RfqReader, "rfq" | "bids"> & Witnessed,
  id: number,
): Promise<{ rfq: RfqView; bids: BidView[] }> {
  const read = (from: Pick<RfqReader, "rfq" | "bids">) => Promise.all([from.rfq(id), from.bids(id)]);
  const [[rfq, bids], [otherRfq, otherBids]] = await Promise.all([read(reader), askWitness(reader, read)]);
  if (rfq.winner !== otherRfq.winner) throw new WitnessError();
  if (fixedRfq(rfq) !== fixedRfq(otherRfq) || fixedBids(bids) !== fixedBids(otherBids)) throw new WitnessError();
  return { rfq, bids };
}
