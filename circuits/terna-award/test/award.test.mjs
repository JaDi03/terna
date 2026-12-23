// Real proofs with the tracked keys: honest awards prove and verify, dishonest ones cannot be proven.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { FIELD, MAX, MIN, USDC, bids, input, prove, verify } from "./helpers.mjs";

after(() => globalThis.curve_bn128?.terminate());

const withPrice = (price) => [{ ...bids[0], price }, bids[1], bids[2]];

const provable = {
  "the lowest bid wins under the ceiling": { ceiling: 295n * USDC, winner: 1n },
  "the lowest bid wins with no ceiling": { winner: 1n },
  "a bid equal to the ceiling wins": { ceiling: 280n * USDC, winner: 1n },
  "the next lowest wins when the lowest does not count": { valid: [1n, 0n, 1n], winner: 0n },
  "either bid of a tie wins": { list: withPrice(280n * USDC), winner: 0n },
  "the smallest and largest amounts are allowed": {
    list: [{ ...bids[0], price: MIN }, { ...bids[1], price: MAX }, bids[2]],
    winner: 0n,
  },
  "void when every bid is above the ceiling": { ceiling: 250n * USDC, mode: 1n },
};

for (const [name, options] of Object.entries(provable)) {
  test(name, async () => {
    assert.equal(await verify(await prove(await input(options))), true);
  });
}

const impossible = {
  "a winner that is not the lowest": { winner: 0n },
  "a winner that does not count": { valid: [1n, 0n, 1n], winner: 1n },
  "a winner in an empty slot": { winner: 5n },
  "a winner outside the slots": { winner: 12n },
  "a winner above the ceiling": { ceiling: 270n * USDC, winner: 1n },
  "a price other than the committed one": {
    winner: 0n,
    over: { price: [270n * USDC, 280n * USDC, 310n * USDC, ...Array(7).fill(0n)] },
  },
  "a ceiling other than the committed one": { ceiling: 270n * USDC, winner: 1n, over: { ceiling: 295n * USDC } },
  "void while a bid fits": { ceiling: 295n * USDC, mode: 1n },
  "void while a bid equals the ceiling": { ceiling: 280n * USDC, mode: 1n },
  "void with no ceiling": { mode: 1n },
  "a price of zero": { list: withPrice(0n), winner: 0n },
  "a price below the minimum": { list: withPrice(MIN - 1n), winner: 0n },
  "a price above the maximum": { list: withPrice(MAX + 1n), winner: 1n },
  "a price of 2^64": { list: withPrice(1n << 64n), winner: 1n },
  "a price that wraps around the field": { list: withPrice(FIELD - 1n), winner: 0n },
  "a price that wraps to a small number": { list: withPrice(FIELD - (1n << 64n)), winner: 0n },
};

for (const [name, options] of Object.entries(impossible)) {
  test(`cannot prove ${name}`, async () => {
    const signals = await input(options);
    await assert.rejects(prove(signals), /Assert Failed/);
  });
}

test("a proof does not verify for another winner", async () => {
  const { proof, publicSignals } = await prove(await input({ winner: 1n }));
  const winnerSignal = 22;
  assert.equal(publicSignals[winnerSignal], "1");
  const other = publicSignals.with(winnerSignal, "0");
  assert.equal(await verify({ proof, publicSignals: other }), false);
});
