import { expect, it, vi } from "vitest";
import type { BidView, RfqReader, RfqView } from "../src/rfq.ts";
import { agreedBids, askWitness } from "../src/witness.ts";

const rfq = { id: 4, phase: "closed", buyer: "aa", closesAt: new Date(0), drandRound: 5n, bond: 1n, invited: ["01", "02"] } as RfqView;
const bid = (supplier: string, first = 1): BidView => ({ supplier, commitment: "0x1", envelope: new Uint8Array([first, 2, 3]), bond: "Held" });
const node = (bids: BidView[], said: Partial<RfqView> = {}, witnesses: RfqReader[] = []) =>
  ({ rfq: () => Promise.resolve({ ...rfq, ...said }), bids: () => Promise.resolve(bids), witnesses }) as unknown as RfqReader;
const honest = [bid("01"), bid("02")];

it("gives the bids two nodes agree on, whatever each knows about what came later", async () => {
  const late = node([bid("02"), { ...bid("01"), bond: "Invalid" }], { phase: "opening" });
  expect((await agreedBids(node(honest, {}, [late]), 4)).bids).toEqual(honest);
});

it.each([
  ["one changed byte", [bid("01"), bid("02", 9)], {}],
  ["a missing bid", [bid("01")], {}],
  ["another commitment", [bid("01"), { ...bid("02"), commitment: "0x2" }], {}],
  ["another round", honest, { drandRound: 6n }],
])("refuses %s, whichever node says it", async (_what, bids, said) => {
  await expect(agreedBids(node(bids, said, [node(honest)]), 4)).rejects.toThrow("second node");
  await expect(agreedBids(node(honest, {}, [node(bids, said)]), 4)).rejects.toThrow("second node");
});

it("asks the next node when one does not answer, and only then", async () => {
  const ask = vi.fn((witness: RfqReader) => (witness === down ? Promise.reject(new Error("down")) : Promise.resolve("yes")));
  const [down, up, spare] = [node([]), node([]), node([])];
  expect(await askWitness({ witnesses: [down, up, spare] }, ask)).toBe("yes");
  expect(ask).toHaveBeenCalledTimes(2);
  await expect(askWitness({ witnesses: [down] }, ask)).rejects.toThrow("second node");
});
