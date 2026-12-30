import { bn254 } from "@noble/curves/bn254.js";
import key from "../../../circuits/terna-award/keys/verification_key.json" with { type: "json" };
import type { AwardInputs } from "./award.ts";

/** The public inputs of award.circom, in its own order. */
export const PUBLIC_INPUTS = ["cPay", "valid", "hasCeiling", "ceilingCommitment", "winner", "minAmount", "maxAmount", "mode"];
const PROOF_BYTES = 256;

const { Fp, Fp2, Fp12 } = bn254.fields;
const G1 = bn254.G1.Point;
const G2 = bn254.G2.Point;

const g1 = ([x = "", y = ""]: string[]) => G1.fromAffine({ x: BigInt(x), y: BigInt(y) });
const g2 = ([x = [], y = []]: string[][]) => {
  const part = ([real = "", imaginary = ""]: string[]) => Fp2.fromBigTuple([BigInt(real), BigInt(imaginary)]);
  return G2.fromAffine({ x: part(x), y: part(y) });
};
const [constant = G1.ZERO, ...terms] = key.IC.map(g1);
const [alpha, beta, gamma, delta] = [g1(key.vk_alpha_1), g2(key.vk_beta_2), g2(key.vk_gamma_2), g2(key.vk_delta_2)];

/** Points a, b and c of a proof, as the contract reads them: each half of b starts with its imaginary part. */
function pointsOf(proof: Uint8Array) {
  const number = (word: number) => {
    const value = proof.subarray(word * 32, (word + 1) * 32).reduce((total, byte) => (total << 8n) | BigInt(byte), 0n);
    if (value >= Fp.ORDER) throw new Error("not a number of the field");
    return value;
  };
  const pair = (word: number) => Fp2.fromBigTuple([number(word + 1), number(word)]);
  const a = G1.fromAffine({ x: number(0), y: number(1) });
  const b = G2.fromAffine({ x: pair(2), y: pair(4) });
  const c = G1.fromAffine({ x: number(6), y: number(7) });
  for (const point of [a, b, c]) {
    point.assertValidity();
    if (point.is0()) throw new Error("a proof has no point at infinity");
  }
  return { a, b, c };
}

/**
 * Whether `proof` is valid for the public part of `inputs`, with the key of the deployed verifier. It runs on this
 * device: the amount of a receipt is one of those inputs, and a node asked to check it would learn it.
 */
export function acceptsProof(proof: Uint8Array, inputs: AwardInputs): boolean {
  const values = PUBLIC_INPUTS.flatMap((name) => inputs[name] ?? []).map(BigInt);
  if (values.length !== terms.length) throw new Error("not the inputs of the award circuit");
  if (proof.length !== PROOF_BYTES || values.some((value) => value < 0n || value >= G1.Fn.ORDER)) return false;
  let points;
  try {
    points = pointsOf(proof);
  } catch {
    // Its bytes are not points of the curve
    return false;
  }
  const sum = terms.reduce((total, term, i) => (values[i] ? total.add(term.multiply(values[i])) : total), constant);
  const product = bn254.pairingBatch([
    { g1: points.a.negate(), g2: points.b },
    { g1: alpha, g2: beta },
    { g1: sum, g2: gamma },
    { g1: points.c, g2: delta },
  ]);
  return Fp12.eql(product, Fp12.ONE);
}
