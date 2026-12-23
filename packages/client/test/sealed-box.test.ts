import { Aes256Gcm, CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from "@hpke/core";
import { describe, expect, it } from "vitest";
import { fromHex } from "../src/hex.ts";
import { encryptionKeyOf, open, seal } from "../src/sealed-box.ts";

const seed = () => crypto.getRandomValues(new Uint8Array(32));
const text = new TextEncoder();
const message = new Uint8Array([1, 2, 3]);

/** A box made without this app: good for `honest`, with whatever `other` is given for the second reader. */
async function forge(honest: string, victim: string, other: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const suite = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() });
  const key = seed();
  const digest = async (...parts: Uint8Array<ArrayBuffer>[]) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", await new Blob(parts).arrayBuffer()));
  const publicKey = fromHex(honest);
  const ekm = await digest(text.encode("terna/box-slot/v1"), key, Uint8Array.of(0), publicKey);
  const recipientPublicKey = await suite.kem.deserializePublicKey(publicKey);
  const sender = await suite.createSenderContext({ recipientPublicKey, info: text.encode("test"), ekm });
  const header = Uint8Array.from([
    2,
    ...(await digest(text.encode("terna/box-key/v1"), key)),
    2,
    ...publicKey,
    ...new Uint8Array(sender.enc),
    ...new Uint8Array(await sender.seal(key)),
    ...fromHex(victim),
    ...other,
  ]);
  const aes = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
  const body = await crypto.subtle.encrypt({ name: "AES-GCM", iv: new Uint8Array(12), additionalData: header }, aes, message);
  return Uint8Array.from([...header, ...new Uint8Array(body)]);
}

describe("sealed box readers", () => {
  it("does not open for one reader when it was made not to open for another", async () => {
    const [auditor, buyer] = [seed(), seed()];
    const [auditorKey, buyerKey] = await Promise.all([auditor, buyer].map(encryptionKeyOf));
    if (!auditorKey || !buyerKey) throw new Error("no keys");
    const box = await forge(auditorKey, buyerKey, crypto.getRandomValues(new Uint8Array(80)));
    await expect(open(box, buyer, "test")).rejects.toThrow();
    await expect(open(box, auditor, "test")).rejects.toThrow("another reader cannot open");
  });

  it("does not open without a reader that has to be there", async () => {
    const [own, missing] = [seed(), await encryptionKeyOf(seed())];
    const box = await seal(message, [await encryptionKeyOf(own)], "test");
    expect(await open(box, own, "test")).toEqual(message);
    await expect(open(box, own, "test", [missing])).rejects.toThrow("a reader is missing");
  });
});
