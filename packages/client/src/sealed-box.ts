import { Aes256Gcm, CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from "@hpke/core";
import { fromHex, toHex } from "./hex.ts";

/** RFC 9180: X25519, HKDF-SHA-256, AES-256-GCM. */
const suite = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() });
const encoder = new TextEncoder();

const VERSION = 2;
const KEY = 32;
const WRAPPED = KEY + 16;
const SLOT = KEY + KEY + WRAPPED;
const HEADER = 1 + KEY + 1;
/** Safe as a constant because every box has its own key. */
const NONCE = new Uint8Array(12);

type Bytes = Uint8Array<ArrayBuffer>;

export async function encryptionKeyOf(seed: Bytes): Promise<string> {
  const { publicKey } = await suite.kem.deriveKeyPair(seed);
  return toHex(new Uint8Array(await suite.kem.serializePublicKey(publicKey)));
}

/** Pins the content key, so one box cannot open as two different messages for two readers. */
const fingerprint = async (key: Bytes): Promise<Bytes> => {
  const label = encoder.encode("terna/box-key/v1");
  const input = new Uint8Array(label.length + key.length);
  input.set(label);
  input.set(key, label.length);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", input));
};

/**
 * One reader's copy of the content key. Its randomness comes from that key, so whoever opens the box
 * can make every copy again and see that the other readers can open it too.
 */
async function slot(key: Bytes, reader: string, position: number, info: Bytes): Promise<Bytes> {
  const publicKey = fromHex(reader);
  const label = encoder.encode("terna/box-slot/v1");
  const ekm = await crypto.subtle.digest("SHA-256", await new Blob([label, key, Uint8Array.of(position), publicKey]).arrayBuffer());
  const recipientPublicKey = await suite.kem.deserializePublicKey(publicKey);
  const sender = await suite.createSenderContext({ recipientPublicKey, info, ekm });
  const bytes = new Uint8Array(SLOT);
  bytes.set(publicKey);
  bytes.set(new Uint8Array(sender.enc), KEY);
  bytes.set(new Uint8Array(await sender.seal(key)), KEY + KEY);
  return bytes;
}

/**
 * Encrypts once for several readers. `context` binds the box to its purpose: it does not open
 * under another one. Layout: version, key fingerprint, reader count, one slot per reader (public
 * key, HPKE key share, wrapped content key), ciphertext.
 */
export async function seal(message: Bytes, readers: string[], context: string): Promise<Bytes> {
  if (readers.length === 0 || readers.length > 255) throw new Error("a box needs 1 to 255 readers");
  const info = encoder.encode(context);
  const key = crypto.getRandomValues(new Uint8Array(KEY));
  const header = new Uint8Array(HEADER + readers.length * SLOT);
  header[0] = VERSION;
  header.set(await fingerprint(key), 1);
  header[HEADER - 1] = readers.length;
  for (const [i, reader] of readers.entries()) {
    header.set(await slot(key, reader, i, info), HEADER + i * SLOT);
  }
  const aes = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
  // The header is authenticated: nobody can add or remove readers
  const body = await crypto.subtle.encrypt({ name: "AES-GCM", iv: NONCE, additionalData: header }, aes, message);
  const box = new Uint8Array(header.length + body.byteLength);
  box.set(header);
  box.set(new Uint8Array(body), header.length);
  return box;
}

/**
 * The message, or null when this company is not one of the readers. Throws if the box was altered, or if
 * any of its readers, or of `required`, could not open it as well.
 */
export async function open(box: Bytes, seed: Bytes, context: string, required: string[] = []): Promise<Bytes | null> {
  const count = box[HEADER - 1] ?? 0;
  const headerLength = HEADER + count * SLOT;
  if (box[0] !== VERSION || count === 0 || box.length < headerLength) throw new Error("not a sealed box");
  const recipientKey = await suite.kem.deriveKeyPair(seed);
  const own = toHex(new Uint8Array(await suite.kem.serializePublicKey(recipientKey.publicKey)));
  for (let at = HEADER; at < headerLength; at += SLOT) {
    if (toHex(box.subarray(at, at + KEY)) !== own) continue;
    const recipient = await suite.createRecipientContext({
      recipientKey: recipientKey.privateKey,
      enc: box.slice(at + KEY, at + KEY + KEY),
      info: encoder.encode(context),
    });
    const key = new Uint8Array(await recipient.open(box.slice(at + KEY + KEY, at + SLOT)));
    if (toHex(await fingerprint(key)) !== toHex(box.subarray(1, 1 + KEY))) throw new Error("the box was altered");
    const readers = Array.from({ length: count }, (_, i) => box.slice(HEADER + i * SLOT, HEADER + (i + 1) * SLOT));
    for (const [i, given] of readers.entries()) {
      const expected = await slot(key, toHex(given.subarray(0, KEY)), i, encoder.encode(context));
      if (toHex(expected) !== toHex(given)) throw new Error("another reader cannot open the box");
    }
    const listed = readers.map((given) => toHex(given.subarray(0, KEY)));
    if (!required.every((reader) => listed.includes(reader))) throw new Error("a reader is missing");
    const aes = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]);
    const params = { name: "AES-GCM", iv: NONCE, additionalData: box.slice(0, headerLength) };
    return new Uint8Array(await crypto.subtle.decrypt(params, aes, box.slice(headerLength)));
  }
  return null;
}
