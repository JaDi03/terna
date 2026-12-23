import { STATE_3, STATE_4 } from "./poseidon2-constants.ts";

/** Order of the BN254 scalar field, where every commitment lives. */
export const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

const FULL_ROUNDS = 8;

const sbox = (x: bigint): bigint => {
  const x2 = (x * x) % FIELD;
  return (((x2 * x2) % FIELD) * x) % FIELD;
};

const externalLayer = (state: bigint[]): bigint[] => {
  if (state.length !== 4) {
    const total = state.reduce((sum, x) => sum + x, 0n);
    return state.map((x) => (total + x) % FIELD);
  }
  const [a = 0n, b = 0n, c = 0n, d = 0n] = state;
  const t0 = a + b;
  const t1 = c + d;
  const t2 = 2n * b + t1;
  const t3 = 2n * d + t0;
  const t4 = 4n * t1 + t3;
  const t5 = 4n * t0 + t2;
  return [t3 + t5, t5, t2 + t4, t4].map((x) => x % FIELD);
};

/** The permutation itself, for a state of 3 or 4 elements. */
export function permute(input: bigint[]): bigint[] {
  const { partial, full, diagonal } = input.length === 4 ? STATE_4 : STATE_3;
  const width = input.length;
  const fullRound = (state: bigint[], round: number) =>
    externalLayer(state.map((x, i) => sbox(x + (full[round * width + i] ?? 0n))));
  let state = externalLayer(input);
  for (let round = 0; round < FULL_ROUNDS / 2; round++) state = fullRound(state, round);
  for (const constant of partial) {
    const [first = 0n, ...rest] = state;
    const next = [sbox(first + constant), ...rest];
    const total = next.reduce((sum, x) => sum + x, 0n);
    state = next.map((x, i) => (total + x * (diagonal[i] ?? 0n)) % FIELD);
  }
  for (let round = FULL_ROUNDS / 2; round < FULL_ROUNDS; round++) state = fullRound(state, round);
  return state;
}

/** Hash of 2 or 3 field elements, the same one the circuits and the pool use. */
export function poseidon2(inputs: [bigint, bigint] | [bigint, bigint, bigint], domain: bigint): bigint {
  for (const x of inputs) if (x < 0n || x >= FIELD) throw new Error("not a field element");
  return permute([...inputs, domain])[0] ?? 0n;
}

const NOTE_DOMAIN = 1n;
const CEILING_DOMAIN = 0x54n;

/** The pool note that pays a bid; publishing it reveals neither price nor supplier. */
export const noteCommitment = (price: bigint, noteKey: bigint, blinding: bigint): bigint =>
  poseidon2([price, noteKey, blinding], NOTE_DOMAIN);

export const ceilingCommitment = (ceiling: bigint, salt: bigint): bigint => poseidon2([ceiling, salt], CEILING_DOMAIN);

/** Uniform in the field: 48 random bytes leave no measurable bias. */
export function randomElement(): bigint {
  const bytes = crypto.getRandomValues(new Uint8Array(48));
  return bytes.reduce((total, byte) => (total << 8n) | BigInt(byte), 0n) % FIELD;
}
