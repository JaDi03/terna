import { bls12_381 } from "@noble/curves/bls12-381";
import { defaultChainInfo, roundTime, type ChainClient } from "tlock-js";
import { failed, inOrder } from "./nodes.ts";

/** drand's public servers: https://docs.drand.love/developer/http-api/ */
export const DRAND_URLS = ["https://drand.cloudflare.com", "https://api.drand.sh", "https://api2.drand.sh", "https://api3.drand.sh"];
/** A server that takes a question and never answers counts as one that is down. */
const ANSWER_MS = 3_000;

/** When drand publishes a round. The contract locks the bids to one about 30 seconds after the deadline. */
export const publishedAt = (round: bigint): Date => new Date(roundTime(defaultChainInfo, Number(round)));

/** Seconds the contract leaves between the deadline and the round that opens the bids. */
const LOCK_MARGIN_SECS = 30;

/** The round the contract picks for a deadline: the first one published after its margin. */
export const closingRound = (closesAt: Date): bigint => {
  const { genesis_time: genesis, period } = defaultChainInfo;
  return BigInt(Math.ceil((Math.floor(closesAt.getTime() / 1000) + LOCK_MARGIN_SECS - genesis) / period) + 1);
};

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

/** The signature of a published round, from the first server that gives a real one. */
async function signatureOf(round: bigint): Promise<string> {
  const errors: unknown[] = [];
  for (const url of inOrder(DRAND_URLS, (server) => server)) {
    try {
      const answer = await fetch(`${url}/${defaultChainInfo.hash}/public/${String(round)}`, { signal: AbortSignal.timeout(ANSWER_MS) });
      if (!answer.ok) throw new Error(`drand: ${String(answer.status)}`);
      const { signature } = (await answer.json()) as { signature?: unknown };
      if (typeof signature !== "string" || !(await isRoundSignature(round, signature))) throw new Error("drand: not its signature");
      return signature;
    } catch (error) {
      failed(url);
      errors.push(error);
    }
  }
  throw errors[0];
}

/** drand as tlock-js asks for it. What never changes about it is known here, so sealing a bid asks no server. */
export const drandClient = (sign: (round: bigint) => Promise<string>, info = defaultChainInfo): ChainClient => ({
  options: { disableBeaconVerification: true, noCache: false },
  latest: () => Promise.reject(new Error("only published rounds are asked for")),
  get: async (round) => ({ round, randomness: "", signature: await sign(BigInt(round)) }),
  chain: () => ({ baseUrl: "", info: () => Promise.resolve(info) }),
});

export const quicknet = drandClient(signatureOf);

/** drand's signature of a published round, in the uncompressed form the contract verifies. */
export async function closeSignature(round: bigint): Promise<Uint8Array<ArrayBuffer>> {
  return Uint8Array.from(bls12_381.G1.Point.fromHex(await signatureOf(round)).toBytes(false));
}
