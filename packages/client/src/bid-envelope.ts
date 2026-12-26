import { Buffer } from "buffer";
import { defaultChainInfo, timelockDecrypt, timelockEncrypt, type ChainClient } from "tlock-js";
import { drandClient, quicknet } from "./drand.ts";
import { FIELD, noteCommitment } from "./poseidon2.ts";
import { open, seal } from "./sealed-box.ts";

/** What a supplier offers, and everything needed to pay the offer to them in private. */
export interface BidSecret {
  price: bigint;
  noteKey: bigint;
  blinding: bigint;
  /** Key the pool encrypts the supplier's payment notice to. */
  noteEncryptionKey: Uint8Array<ArrayBuffer>;
}

const AGE_HEADER = "-----BEGIN AGE ENCRYPTED FILE-----";
const AGE_FOOTER = "-----END AGE ENCRYPTED FILE-----";
const AGE_LINE = /.{1,64}/g;
const PRICE = 8;
const ELEMENT = 32;
const FIXED = PRICE + 2 * ELEMENT;
/** What the pool encrypts payment notices to. */
export const NOTE_ENCRYPTION_KEY_BYTES = 1216;

type Bytes = Uint8Array<ArrayBuffer>;

/** Ties an envelope to one supplier in one RFQ, so nobody can submit a copy as their own. */
export const bidContext = (contract: string, rfq: number, supplier: string): string =>
  `terna/bid/v1|${contract}|${String(rfq)}|${supplier}`;

export const toBytes = (value: bigint, length: number): Bytes => {
  const bytes = new Uint8Array(length);
  for (let i = length - 1; i >= 0; i--, value >>= 8n) bytes[i] = Number(value & 0xffn);
  if (value !== 0n) throw new Error("the number does not fit");
  return bytes;
};
export const toNumber = (bytes: Bytes): bigint => bytes.reduce((total, byte) => (total << 8n) | BigInt(byte), 0n);

function encode({ price, noteKey, blinding, noteEncryptionKey }: BidSecret): Bytes {
  const bytes = new Uint8Array(FIXED + noteEncryptionKey.length);
  bytes.set(toBytes(price, PRICE));
  bytes.set(toBytes(noteKey, ELEMENT), PRICE);
  bytes.set(toBytes(blinding, ELEMENT), PRICE + ELEMENT);
  bytes.set(noteEncryptionKey, FIXED);
  return bytes;
}

function decode(bytes: Bytes): BidSecret {
  if (bytes.length <= FIXED) throw new Error("not a bid");
  return {
    price: toNumber(bytes.slice(0, PRICE)),
    noteKey: toNumber(bytes.slice(PRICE, PRICE + ELEMENT)),
    blinding: toNumber(bytes.slice(PRICE + ELEMENT, FIXED)),
    noteEncryptionKey: bytes.slice(FIXED),
  };
}

/** Locks `inner` until drand publishes `round`. */
export async function lockUntil(round: bigint, inner: Bytes): Promise<Bytes> {
  const armored = await timelockEncrypt(Number(round), Buffer.from(inner), quicknet);
  const body = armored.replace(AGE_HEADER, "").replace(AGE_FOOTER, "").replace(/\s/g, "");
  return Uint8Array.from(Buffer.from(body, "base64"));
}

/** What `lockUntil` locked. Throws before its round, or if it is damaged. */
export async function unlock(envelope: Bytes, drand: ChainClient): Promise<Bytes> {
  const lines = Buffer.from(envelope).toString("base64").match(AGE_LINE) ?? [];
  return Uint8Array.from(await timelockDecrypt([AGE_HEADER, ...lines, AGE_FOOTER, ""].join("\n"), drand));
}

/** Whether an opened bid is the one its supplier committed to on chain. */
export const fitsNote = ({ price, noteKey, blinding }: BidSecret, commitment: bigint): boolean =>
  noteKey < FIELD && blinding < FIELD && noteCommitment(price, noteKey, blinding) === commitment;

/**
 * Double envelope: readable only by `readers`, and by them only once drand publishes `round`.
 * `check` is one of the readers' own seeds: the envelope is opened with it before it is returned,
 * because a bid that cannot be opened costs the supplier its deposit.
 */
export async function sealBid(
  bid: BidSecret,
  readers: string[],
  context: string,
  round: bigint,
  check: Bytes,
): Promise<Bytes> {
  const inner = await seal(encode(bid), readers, context);
  const opened = await open(inner, check, context);
  if (!opened || !fitsNote(decode(opened), noteCommitment(bid.price, bid.noteKey, bid.blinding))) {
    throw new Error("the envelope does not open to this bid");
  }
  return lockUntil(round, inner);
}

/** Opens envelopes of one round with a signature already at hand, without asking drand. */
export function closedRound(round: bigint, signature: string): ChainClient {
  // The round is over whatever this device's clock says
  const info = { ...defaultChainInfo, genesis_time: 0 };
  const sign = (asked: bigint) =>
    asked === round ? Promise.resolve(signature) : Promise.reject(new Error("the envelope is locked to another round"));
  return drandClient(sign, info);
}

/** The bid, or null when this company is not a reader. Throws before the round, if it is damaged or if `required` cannot read it. */
export async function openBid(
  envelope: Bytes,
  seed: Bytes,
  context: string,
  drand: ChainClient = quicknet,
  required: string[] = [],
): Promise<BidSecret | null> {
  const opened = await open(await unlock(envelope, drand), seed, context, required);
  return opened && decode(opened);
}
