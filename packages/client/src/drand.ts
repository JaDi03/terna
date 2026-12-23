import { bls12_381 } from "@noble/curves/bls12-381";
import { defaultChainInfo, mainnetClient, roundTime, type ChainClient } from "tlock-js";

/** When drand publishes a round. The contract locks the bids to one about 30 seconds after the deadline. */
export const publishedAt = (round: bigint): Date => new Date(roundTime(defaultChainInfo, Number(round)));

const CIPHERSUITE = "BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_";

/** Whether `signature` is really drand's for `round`, whoever it came from. */
export async function isRoundSignature(round: bigint, signature: string): Promise<boolean> {
  const { shortSignatures } = bls12_381;
  const number = new Uint8Array(8);
  new DataView(number.buffer).setBigUint64(0, round);
  const message = shortSignatures.hash(new Uint8Array(await crypto.subtle.digest("SHA-256", number)), CIPHERSUITE);
  try {
    return shortSignatures.verify(bls12_381.G1.Point.fromHex(signature), message, defaultChainInfo.public_key);
  } catch {
    return false;
  }
}

/** drand's signature of a published round, in the uncompressed form the contract verifies. */
export async function closeSignature(
  round: bigint,
  drand: ChainClient = mainnetClient(),
): Promise<Uint8Array<ArrayBuffer>> {
  const { signature } = await drand.get(Number(round));
  return Uint8Array.from(bls12_381.G1.Point.fromHex(signature).toBytes(false));
}
