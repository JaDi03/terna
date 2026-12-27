import { babyjubjub } from "@noble/curves/misc.js";
import { nativeToScVal, scValToNative } from "@stellar/stellar-sdk";
import type { History } from "./history.ts";
import { FIELD, noteCommitment, permute } from "./poseidon2.ts";

/** A pool note as only the auditor sees it. */
export interface ViewedNote {
  amount: bigint;
  noteKey: bigint;
  blinding: bigint;
}

/** A note's secrets as the pool publishes them, encrypted to the Global View Key. */
export interface ViewCiphertext {
  r: { x: bigint; y: bigint };
  c1: bigint;
  c2: bigint;
  c3: bigint;
}

const KEYSTREAM_DOMAIN = 6n;

/**
 * Opens a note with the Global View Key, as in globalViewKey.circom of Stellar Private Payments.
 * Null unless what it reads is exactly the note behind `commitment`.
 */
export function viewNote({ r, c1, c2, c3 }: ViewCiphertext, viewKey: string, commitment: bigint): ViewedNote | null {
  const scalar = BigInt(viewKey) % babyjubjub.Point.Fn.ORDER;
  const point = babyjubjub.Point.fromAffine(r);
  point.assertValidity();
  const { x, y } = point.multiply(scalar).clearCofactor().toAffine();
  const [k1 = 0n, k2 = 0n, k3 = 0n] = permute([x, y, 0n, KEYSTREAM_DOMAIN]);
  const less = (a: bigint, b: bigint) => (((a - b) % FIELD) + FIELD) % FIELD;
  const note = { noteKey: less(c1, k1), amount: less(c2, k2), blinding: less(c3, k3) };
  return noteCommitment(note.amount, note.noteKey, note.blinding) === commitment ? note : null;
}

/** A payment as it happened inside the pool. */
export interface PoolPayment extends ViewedNote {
  transaction: string;
  at: Date;
}

const noteId = (commitment: bigint) => nativeToScVal(commitment, { type: "u256" });

/** Whether not finding the note `commitment` since `since` means that it is not in the pool. */
export const knowsPayment = (history: History, commitment: bigint, since: Date): Promise<boolean> =>
  history.knows(history.network.poolContract, noteId(commitment), since);

/** The note `commitment` as the pool created it since `since`, or null when it is not there. */
export async function readPayment(
  history: History,
  viewKey: string,
  commitment: bigint,
  since: Date,
): Promise<PoolPayment | null> {
  const event = await history.once(history.network.poolContract, "new_commitment_event", noteId(commitment), since);
  if (!event) return null;
  const { gvk_ciphertext: ciphertext } = scValToNative(event.value) as { gvk_ciphertext: ViewCiphertext };
  const note = viewNote(ciphertext, viewKey, commitment);
  if (!note) throw new Error("the view key does not open this payment");
  return { ...note, transaction: event.txHash, at: new Date(event.ledgerClosedAt) };
}
