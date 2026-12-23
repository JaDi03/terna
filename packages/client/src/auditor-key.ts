const encoder = new TextEncoder();
const VIEW_KEY = /^0x[0-9a-f]{64}$/i;

/** Fixed forever: the contract stores the public key it leads to, and the apps seal every bid to it. */
const SALT = encoder.encode("terna/auditor/v1");

/**
 * Opens the bids sealed to the auditor. It comes from the pool's Global View Key, so the auditor has a
 * single key to load and keep.
 */
export async function auditorEncryptionSeed(viewKey: string): Promise<Uint8Array<ArrayBuffer>> {
  if (!VIEW_KEY.test(viewKey)) throw new Error("the view key must be 0x and 64 hexadecimal characters");
  const bytes = Uint8Array.from(viewKey.slice(2).match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
  const master = await crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveBits"]);
  const params = { name: "HKDF", hash: "SHA-256", salt: SALT, info: encoder.encode("encryption") };
  return new Uint8Array(await crypto.subtle.deriveBits(params, master, 256));
}
