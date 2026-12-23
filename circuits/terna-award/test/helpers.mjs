// Sample RFQ of three bids, and helpers to build circuit inputs from it.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as snarkjs from "snarkjs";

export const path = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));

export const SLOTS = 10;
export const USDC = 10_000_000n; // 7 decimals
export const MIN = USDC;
export const MAX = 10_000n * USDC;
export const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

export const bids = [
  { price: 300n * USDC, notePk: 1001n, blinding: 2001n },
  { price: 280n * USDC, notePk: 1002n, blinding: 2002n },
  { price: 310n * USDC, notePk: 1003n, blinding: 2003n },
];
export const ceilingSalt = 3001n;

const pad = (list) => [...list, ...Array(SLOTS - list.length).fill(0n)];

async function hashes(list, ceiling) {
  const wtns = { type: "mem" };
  const input = {
    price: list.map((b) => b.price),
    notePk: list.map((b) => b.notePk),
    blinding: list.map((b) => b.blinding),
    ceiling,
    ceilingSalt,
  };
  await snarkjs.wtns.calculate(input, path("build/hashes_js/hashes.wasm"), wtns);
  const out = await snarkjs.wtns.exportJson(wtns);
  return { cPay: out.slice(1, 4).map(BigInt), ceilingCommitment: BigInt(out[4]) };
}

/** Circuit input for the sample bids; `over` replaces any signal afterwards. */
export async function input({ list = bids, ceiling = null, valid = [1n, 1n, 1n], winner = 0n, mode = 0n, over = {} }) {
  const h = await hashes(list, ceiling ?? 0n);
  return {
    cPay: pad(h.cPay),
    valid: pad(valid),
    hasCeiling: ceiling === null ? 0n : 1n,
    ceilingCommitment: ceiling === null ? 0n : h.ceilingCommitment,
    winner,
    minAmount: MIN,
    maxAmount: MAX,
    mode,
    price: pad(list.map((b) => b.price)),
    notePk: pad(list.map((b) => b.notePk)),
    blinding: pad(list.map((b) => b.blinding)),
    ceiling: ceiling ?? 0n,
    ceilingSalt,
    ...over,
  };
}

/** Throws when the input breaks a constraint. */
export const prove = (signals) =>
  snarkjs.groth16.fullProve(signals, path("build/award_js/award.wasm"), path("keys/award.zkey"));

const vk = JSON.parse(readFileSync(path("keys/verification_key.json"), "utf8"));
export const verify = ({ publicSignals, proof }) => snarkjs.groth16.verify(vk, publicSignals, proof);
