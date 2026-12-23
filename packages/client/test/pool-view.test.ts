import { babyjubjub } from "@noble/curves/misc.js";
import { describe, expect, it } from "vitest";
import { viewNote } from "../src/pool-view.ts";
import { FIELD, noteCommitment, permute } from "../src/poseidon2.ts";

const viewKey = `0x${"0a".repeat(32)}`;
const note = { amount: 50_000_000n, noteKey: 1001n, blinding: FIELD - 2n };
const commitment = noteCommitment(note.amount, note.noteKey, note.blinding);

/** As the pool's circuit encrypts it: R = r·G, S = r·(8·D). */
function encrypt(r: bigint) {
  const { BASE } = babyjubjub.Point;
  const authority = BASE.multiply(BigInt(viewKey) % babyjubjub.Point.Fn.ORDER);
  const shared = authority.clearCofactor().multiply(r).toAffine();
  const [k1 = 0n, k2 = 0n, k3 = 0n] = permute([shared.x, shared.y, 0n, 6n]);
  return {
    r: BASE.multiply(r).toAffine(),
    c1: (note.noteKey + k1) % FIELD,
    c2: (note.amount + k2) % FIELD,
    c3: (note.blinding + k3) % FIELD,
  };
}

describe("viewNote", () => {
  it("reads the amount and the recipient of a payment", () => {
    expect(viewNote(encrypt(12345n), viewKey, commitment)).toEqual(note);
  });

  it("shows nothing that is not the note behind the commitment", () => {
    const ciphertext = encrypt(12345n);
    expect(viewNote(ciphertext, `0x${"0b".repeat(32)}`, commitment)).toBeNull();
    expect(viewNote({ ...ciphertext, c2: ciphertext.c2 + 1n }, viewKey, commitment)).toBeNull();
    expect(viewNote(ciphertext, viewKey, commitment + 1n)).toBeNull();
    expect(() => viewNote({ ...ciphertext, r: { x: 1n, y: 1n } }, viewKey, commitment)).toThrow();
  });
});
