import { Keypair } from "@stellar/stellar-sdk";
import { toHex } from "./hex.ts";

const encoder = new TextEncoder();
const SECRET_BYTES = 32;

/** Fixed forever: another label or salt gives a company different keys and strands its money. */
const SALT = encoder.encode("terna/keys/v1");

export interface CompanyKeys {
  /** Signs as the company; its public key is the company's id on the contract. */
  identity: Keypair;
  /** Stellar account that receives USDC and deposits it to the private pool. */
  account: Keypair;
  /** Opens what other people encrypt to this company. */
  encryptionSeed: Uint8Array<ArrayBuffer>;
  /** Encrypts the local copy of the private balance. */
  storageKey: Uint8Array<ArrayBuffer>;
  /**
   * Throwaway account that acts in one RFQ, one withdrawal or one join of notes. The contract shows whose it is in
   * an RFQ, but nothing links it with the account that deposits, nor a withdrawal or a join with anyone.
   */
  throwawayAccount(purpose: "buy" | "bid" | "withdraw" | "join", context: string): Promise<Keypair>;
}

/**
 * Rebuilds every key of a company from its passkey secret, so there is nothing to back up.
 * `company` tells apart the companies one passkey runs in the guided tour.
 */
export async function deriveCompanyKeys(secret: Uint8Array<ArrayBuffer>, company = "main"): Promise<CompanyKeys> {
  if (secret.length !== SECRET_BYTES) throw new Error("the passkey secret must be 32 bytes");
  const master = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);

  // Each part is length-prefixed so two different lists never give the same label
  const derive = async (...parts: string[]): Promise<Uint8Array<ArrayBuffer>> => {
    const info = [company, ...parts].map((part) => `${String(encoder.encode(part).length)}:${part}`).join("");
    const params = { name: "HKDF", hash: "SHA-256", salt: SALT, info: encoder.encode(info) };
    return new Uint8Array(await crypto.subtle.deriveBits(params, master, SECRET_BYTES * 8));
  };
  const keypair = async (...parts: string[]) => Keypair.fromRawEd25519Seed(await derive(...parts));

  const [identity, account, encryptionSeed, storageKey] = await Promise.all([
    keypair("identity"),
    keypair("account"),
    derive("encryption"),
    derive("storage"),
  ]);
  return {
    identity,
    account,
    encryptionSeed,
    storageKey,
    throwawayAccount: (purpose, context) => keypair("throwaway", purpose, context),
  };
}

/** The company's id on the contract, as shown to people and sent to the operator. */
export const companyId = (keys: CompanyKeys): string => toHex(keys.identity.rawPublicKey());
