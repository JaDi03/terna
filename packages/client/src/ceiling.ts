import { closedRound, lockUntil, toBytes, toNumber, unlock } from "./bid-envelope.ts";
import { ceilingCommitment, randomElement } from "./poseidon2.ts";
import type { Network } from "./network.ts";
import type { RfqReader, RfqView } from "./rfq.ts";
import { open, seal } from "./sealed-box.ts";

type Bytes = Uint8Array<ArrayBuffer>;

/** The most a buyer accepts to pay in an RFQ. The salt keeps anyone from finding it by trying amounts. */
export interface Ceiling {
  amount: bigint;
  salt: bigint;
}

/** What the contract keeps of it: a commitment that binds the buyer, and an envelope for the buyer and the auditor. */
export interface SealedCeiling {
  commitment: bigint;
  envelope: Bytes;
}

const AMOUNT = 8;
const SALT = 32;

const contextOf = (contract: string, requestHash: string) => `terna/ceiling/v1|${contract}|${requestHash}`;

/** Seals a maximum until drand publishes `round`. `check` is the buyer's seed: one it could not open would block its own award. */
export async function sealCeiling(
  amount: bigint,
  readers: string[],
  contract: string,
  requestHash: string,
  round: bigint,
  check: Bytes,
): Promise<SealedCeiling> {
  const salt = randomElement();
  const context = contextOf(contract, requestHash);
  const inner = await seal(Uint8Array.from([...toBytes(amount, AMOUNT), ...toBytes(salt, SALT)]), readers, context);
  if (!(await open(inner, check, context))) throw new Error("the envelope does not open");
  return { commitment: ceilingCommitment(amount, salt), envelope: await lockUntil(round, inner) };
}

/** The maximum of a closed RFQ, or null when its buyer set none. */
export async function readCeiling(
  network: Pick<Network, "rfqContract">,
  reader: Pick<RfqReader, "ceiling">,
  rfq: RfqView,
  seed: Bytes,
): Promise<Ceiling | null> {
  if (!rfq.hasCeiling) return null;
  const sealed = await reader.ceiling(rfq.id);
  if (!sealed) throw new Error("the contract did not give the maximum");
  return openCeiling(network.rfqContract, rfq, sealed, seed);
}

/** The maximum of an RFQ whose deadline passed, for its buyer or the auditor. Throws when it is not what the contract holds. */
export async function openCeiling(
  contract: string,
  rfq: Pick<RfqView, "requestHash" | "drandRound" | "drandSignature">,
  { commitment, envelope }: SealedCeiling,
  seed: Bytes,
): Promise<Ceiling> {
  if (!rfq.drandSignature) throw new Error("the maximum is still sealed");
  const inner = await unlock(envelope, closedRound(rfq.drandRound, rfq.drandSignature));
  const opened = await open(inner, seed, contextOf(contract, rfq.requestHash));
  if (opened?.length !== AMOUNT + SALT) throw new Error("this key does not open the maximum");
  const ceiling = { amount: toNumber(opened.slice(0, AMOUNT)), salt: toNumber(opened.slice(AMOUNT)) };
  if (ceilingCommitment(ceiling.amount, ceiling.salt) !== commitment) throw new Error("the maximum is not the one on the contract");
  return ceiling;
}
