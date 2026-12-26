import { bidContext, closedRound, fitsNote, NOTE_ENCRYPTION_KEY_BYTES, openBid, type BidSecret } from "./bid-envelope.ts";
import type { Ceiling } from "./ceiling.ts";
import { isRoundSignature } from "./drand.ts";
import type { Network } from "./network.ts";
import type { BidView, RfqView } from "./rfq.ts";
import { encryptionKeyOf, open, seal } from "./sealed-box.ts";

type Bytes = Uint8Array<ArrayBuffer>;

/**
 * `invalid`: the envelope does not hold the bid its supplier committed to, and costs it the deposit.
 * `removed`: the supplier is no longer approved, so its bid does not count but keeps its deposit.
 */
export type BidStanding = "valid" | "invalid" | "removed";

export interface OpenedBid {
  supplier: string;
  commitment: bigint;
  standing: BidStanding;
  /** Null when the envelope did not open. */
  secret: BidSecret | null;
}

/** Fails when this device cannot decrypt at all, so its own fault is never blamed on a supplier. */
async function checkDecryption(seed: Bytes): Promise<void> {
  const message = crypto.getRandomValues(new Uint8Array(32));
  const opened = await open(await seal(message, [await encryptionKeyOf(seed)], "terna/check/v1"), seed, "terna/check/v1");
  if (opened?.join() !== message.join()) throw new Error("this device cannot open sealed boxes");
}

/**
 * Opens bids with the drand signature the contract verified, for the buyer, the auditor or, with only
 * its own bid, a supplier. Everything it needs is given: no network failure can make a bid look invalid.
 */
export async function openBids(
  network: Network,
  rfq: Pick<RfqView, "id" | "drandRound" | "drandSignature" | "buyerEncryptionKey">,
  bids: BidView[],
  approved: string[],
  seed: Bytes,
): Promise<OpenedBid[]> {
  if (!rfq.drandSignature) throw new Error("the bids are still sealed");
  if (!(await isRoundSignature(rfq.drandRound, rfq.drandSignature))) throw new Error("this is not drand's signature");
  const drand = closedRound(rfq.drandRound, rfq.drandSignature);
  // A bid the buyer or the auditor cannot read is invalid for everyone, whoever looks
  const required = [rfq.buyerEncryptionKey, network.auditorEncryptionKey];
  await checkDecryption(seed);
  const expected = required.includes(await encryptionKeyOf(seed));
  return Promise.all(
    bids.map(async ({ supplier, commitment: hex, envelope }) => {
      const commitment = BigInt(hex);
      const context = bidContext(network.rfqContract, rfq.id, supplier);
      const secret = await openBid(envelope, seed, context, drand, required).catch(() => undefined);
      // The buyer and the auditor must be able to read every bid; anyone else simply is not one of its readers
      if (secret === null && !expected) throw new Error("this key does not open this bid");
      const valid =
        secret &&
        fitsNote(secret, commitment) &&
        secret.price >= network.minAmount &&
        secret.price <= network.maxAmount &&
        secret.noteEncryptionKey.length === NOTE_ENCRYPTION_KEY_BYTES;
      const standing = !approved.includes(supplier) ? "removed" : valid ? "valid" : "invalid";
      return { supplier, commitment, standing, secret: secret ?? null } as const;
    }),
  );
}

/** Whether the buyer can award: the lowest valid price is within its maximum, if it set one. */
export function fitsCeiling(bids: OpenedBid[], ceiling: Ceiling | null): boolean {
  const [winner] = lowestBids(bids);
  const price = bids.find(({ supplier }) => supplier === winner)?.secret?.price;
  return price !== undefined && (ceiling === null || price <= ceiling.amount);
}

/** Suppliers with the lowest valid price. More than one is a tie, which the buyer settles. */
export function lowestBids(bids: OpenedBid[]): string[] {
  const valid = bids.flatMap(({ supplier, standing, secret }) =>
    standing === "valid" && secret ? [{ supplier, price: secret.price }] : [],
  );
  const lowest = valid.reduce<bigint | null>((low, { price }) => (low === null || price < low ? price : low), null);
  return valid.filter(({ price }) => price === lowest).map(({ supplier }) => supplier);
}
