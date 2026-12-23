import { fromHex, toHex } from "./hex.ts";

const PREFIX = "terna-recovery-v1";
const CHECKSUM_DOMAIN = new TextEncoder().encode("terna/recovery/v1");
const CHECKSUM_BYTES = 4;
/** The key anywhere in a text, so the whole saved file can be given back. */
const KEY = new RegExp(`${PREFIX}:([0-9a-f]+):([0-9a-f]+)(?![0-9a-z])`, "i");
const SECRET_HEX = 64;

export type RecoveryProblem = "not-a-key" | "mistyped";

export class RecoveryKeyError extends Error {
  readonly problem: RecoveryProblem;

  constructor(problem: RecoveryProblem) {
    super(`recovery key: ${problem}`);
    this.problem = problem;
  }
}

async function checksum(secret: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", Uint8Array.from([...CHECKSUM_DOMAIN, ...secret]));
  return toHex(new Uint8Array(digest).subarray(0, CHECKSUM_BYTES));
}

/** The secret every key of a company comes from, as text to keep. Whoever has it has the company's money. */
export async function recoveryKeyOf(secret: Uint8Array): Promise<string> {
  return `${PREFIX}:${toHex(secret)}:${await checksum(secret)}`;
}

/** The secret in a saved recovery key. A wrong character is refused: it would open another, empty account. */
export async function readRecoveryKey(text: string): Promise<Uint8Array<ArrayBuffer>> {
  const [, hex = "", sum = ""] = KEY.exec(text) ?? [];
  if (!hex) throw new RecoveryKeyError(text.toLowerCase().includes(PREFIX) ? "mistyped" : "not-a-key");
  if (hex.length !== SECRET_HEX) throw new RecoveryKeyError("mistyped");
  const secret = fromHex(hex.toLowerCase());
  if ((await checksum(secret)) !== sum.toLowerCase()) throw new RecoveryKeyError("mistyped");
  return secret;
}
