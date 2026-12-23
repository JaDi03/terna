import { Address } from "@stellar/stellar-sdk";
import { fromHex } from "./hex.ts";
import type { Payment } from "./private-pool.ts";

const DOMAIN = new TextEncoder().encode("terna-rfq/bond/v1");

/**
 * The note of zero a bond withdrawal has to create, so it only pays for the bid of `supplier` in
 * that RFQ. Nobody holds its key: it carries no money, only the tag of the bid as its blinding.
 */
export async function bondTagNote(contract: string, rfqId: number, supplier: string): Promise<Payment> {
  const id = new Uint8Array(8);
  new DataView(id.buffer).setBigUint64(0, BigInt(rfqId));
  const parts = [DOMAIN, Uint8Array.from(Address.fromString(contract).toScVal().toXdr()), id, fromHex(supplier)];
  const message = await new Blob(parts).arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", message));
  // Below 2^248 it is always a field element
  const blinding = digest.subarray(1).reduce((total, byte) => (total << 8n) | BigInt(byte), 0n);
  return { amount: 0n, noteKey: 0n, blinding };
}
