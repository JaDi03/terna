import { Address, Asset, nativeToScVal, scValToNative, xdr, type rpc } from "@stellar/stellar-sdk";
import { bondTagNote } from "./bond-tag.ts";
import { eventsOfLedger, eventsSince } from "./events.ts";
import { fromHex, toHex } from "./hex.ts";
import type { Network } from "./network.ts";
import { noteCommitment } from "./poseidon2.ts";

/** A bid deposit that reached the contract without its bid: someone sent its pool withdrawal alone. */
export interface Stray {
  /** First note its withdrawal created, which tells it apart. */
  changeNote: bigint;
  amount: bigint;
}

/** A stray deposit with the auditor's word on whose it is. */
export interface SignedStray extends Stray {
  signature: Uint8Array<ArrayBuffer>;
}

const STRAY_DOMAIN = new TextEncoder().encode("terna-rfq/stray/v1");
/** More attempts than one supplier makes in one RFQ. */
const MOST = 50;

/** What the auditor signs to give a stray deposit back; the same bytes as the contract's `stray_message`. */
export function strayMessage(contract: string, supplier: string, { changeNote, amount }: Stray): Uint8Array<ArrayBuffer> {
  const wide = (value: bigint, bytes: number) => fromHex(value.toString(16).padStart(bytes * 2, "0"));
  const address = Uint8Array.from(Address.fromString(contract).toScVal().toXdr());
  const parts = [STRAY_DOMAIN, address, fromHex(supplier), wide(changeNote, 32), wide(amount, 16)];
  return Uint8Array.from(parts.flatMap((part) => [...part]));
}

interface Bidding {
  token: string;
  pool: string;
  rfq: string;
  rfqId: number;
  supplier: string;
  /** Commitment of the note of zero that names this bid. */
  tag: bigint;
}

type Event = Pick<rpc.Api.EventResponse, "topic" | "value"> & { contractId?: { toString(): string } | undefined };

/**
 * The deposits tagged for a bid that no bid took, in the events of one transaction. The pool sends
 * the money first and then creates two notes, the change and the tag; a bid is announced after both.
 */
export function straysIn(events: Event[], { token, pool, rfq, rfqId, supplier, tag }: Bidding): Stray[] {
  const found: Stray[] = [];
  let amount: bigint | null = null;
  let change: bigint | null = null;
  for (const { contractId, topic, value } of events) {
    const contract = contractId?.toString();
    const [name, first, second] = topic.map((part) => scValToNative(part) as unknown);
    if (contract === token && name === "transfer" && first === pool) {
      const data = scValToNative(value) as bigint | { amount: bigint };
      amount = second === rfq ? (typeof data === "bigint" ? data : data.amount) : null;
    } else if (contract === pool && name === "new_commitment_event") {
      if (change === null) {
        change = first as bigint;
        continue;
      }
      if (first === tag && amount !== null) found.push({ changeNote: change, amount });
      amount = null;
      change = null;
    } else if (contract === rfq && name === "bid_submitted" && first === BigInt(rfqId)) {
      // This bid took the deposit right before it
      if (toHex(second as Uint8Array) === supplier) found.pop();
    }
  }
  return found;
}

/** The stray deposits of `supplier` in an RFQ that it has not taken back. The RPC remembers about 7 days. */
export async function findStrays(network: Network, rfqId: number, supplier: string): Promise<Stray[]> {
  const { amount, noteKey, blinding } = await bondTagNote(network.rfqContract, rfqId, supplier);
  const tag = noteCommitment(amount, noteKey, blinding);
  const created = [xdr.ScVal.scvSymbol("new_commitment_event"), nativeToScVal(tag, { type: "u256" })];
  const tagged = await eventsSince(network, network.poolContract, [created], new Date(0), MOST);
  if (tagged.length === 0) return [];

  const token = new Asset(network.usdc.code, network.usdc.issuer).contractId(network.passphrase);
  const bidding = { token, pool: network.poolContract, rfq: network.rfqContract, rfqId, supplier, tag };
  const transactions = new Map(tagged.map(({ txHash, ledger }) => [txHash, ledger]));
  const strays: Stray[] = [];
  for (const [hash, ledger] of transactions) {
    const events = await eventsOfLedger(network, [token, network.poolContract, network.rfqContract], ledger);
    strays.push(...straysIn(events.filter(({ txHash }) => txHash === hash), bidding));
  }
  if (strays.length === 0) return [];
  const returned = await returnedNotes(network, supplier);
  return strays.filter(({ changeNote }) => !returned.has(changeNote));
}

/** The change notes of the stray deposits `supplier` already took back. */
export async function returnedNotes(network: Network, supplier: string): Promise<Set<bigint>> {
  const topic = [xdr.ScVal.scvSymbol("stray_returned"), xdr.ScVal.scvBytes(fromHex(supplier))];
  const events = await eventsSince(network, network.rfqContract, [topic], new Date(0), MOST);
  return new Set(events.map(({ value }) => (scValToNative(value) as { change_note: bigint }).change_note));
}
