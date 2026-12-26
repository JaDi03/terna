import { defaultChainInfo, roundAt } from "tlock-js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Awarder, awardInputs, type AwardError } from "../src/award.ts";
import { bidContext, sealBid, type BidSecret } from "../src/bid-envelope.ts";
import { closeSignature } from "../src/drand.ts";
import { toHex } from "../src/hex.ts";
import { testnet } from "../src/network.ts";
import { fitsCeiling, lowestBids, openBids, type OpenedBid } from "../src/open-bids.ts";
import { ceilingCommitment, noteCommitment } from "../src/poseidon2.ts";
import type { ContractCaller } from "../src/contract-call.ts";
import { deriveCompanyKeys } from "../src/keys.ts";
import type { BidView, RfqReader, RfqView } from "../src/rfq.ts";
import { encryptionKeyOf } from "../src/sealed-box.ts";

const seed = () => crypto.getRandomValues(new Uint8Array(32));
const id = (n: number) => n.toString(16).padStart(64, "0");
const secret = (price: bigint, notice = 1216): BidSecret => ({
  price,
  noteKey: 1001n,
  blinding: 2001n + price,
  noteEncryptionKey: new Uint8Array(notice),
});

// These seal with the real drand network and open without it
describe("opening the bids of a closed RFQ", () => {
  const buyer = seed();
  let round: bigint;
  const auditor = seed();
  let network = testnet;
  let rfq: { id: number; drandRound: bigint; drandSignature: string; buyerEncryptionKey: string };

  const deliver = async (n: number, bid: BidSecret, { at = round, price = bid.price, readers }: { at?: bigint; price?: bigint; readers?: string[] } = {}): Promise<BidView> => {
    const context = bidContext(testnet.rfqContract, 9, id(n));
    const envelope = await sealBid(bid, readers ?? [rfq.buyerEncryptionKey, network.auditorEncryptionKey], context, at, buyer);
    const commitment = `0x${noteCommitment(price, bid.noteKey, bid.blinding).toString(16)}`;
    return { supplier: id(n), commitment, envelope, bond: "Held" };
  };
  const standings = (bids: OpenedBid[]) => bids.map(({ standing }) => standing);

  beforeAll(async () => {
    round = BigInt(roundAt(Date.now() - 60_000, defaultChainInfo));
    network = { ...testnet, auditorEncryptionKey: await encryptionKeyOf(auditor) };
    const drandSignature = toHex(await closeSignature(round));
    rfq = { id: 9, drandRound: round, drandSignature, buyerEncryptionKey: await encryptionKeyOf(buyer) };
  });

  it("gives the buyer and the auditor the same answer, also when one of them was left out", async () => {
    const own = await encryptionKeyOf(buyer);
    const bids = [
      await deliver(1, secret(50_000_000n)),
      await deliver(2, secret(20_000_000n), { readers: [own] }),
    ];
    const everyone = bids.map(({ supplier }) => supplier);
    expect(standings(await openBids(network, rfq, bids, everyone, buyer))).toEqual(["valid", "invalid"]);
    expect(standings(await openBids(network, rfq, bids, everyone, auditor))).toEqual(["valid", "invalid"]);
  });

  it("tells good envelopes from bad ones, one by one", async () => {
    const good = await deliver(1, secret(50_000_000n));
    const cut = await deliver(2, secret(20_000_000n));
    const bids = [
      good,
      { ...cut, envelope: cut.envelope.slice(0, -1) },
      await deliver(3, secret(20_000_000n), { price: 30_000_000n }),
      await deliver(4, secret(20_000_000n), { at: round - 1n }),
      await deliver(5, secret(testnet.minAmount - 1n)),
      await deliver(6, secret(20_000_000n, 32)),
      { ...good, supplier: id(7) },
      await deliver(8, secret(testnet.minAmount)),
      await deliver(10, secret(testnet.maxAmount)),
    ];
    const approved = bids.map(({ supplier }) => supplier).filter((supplier) => supplier !== id(8));
    const opened = await openBids(network, rfq, bids, approved, buyer);
    const bad = Array<string>(6).fill("invalid");
    expect(standings(opened)).toEqual(["valid", ...bad, "removed", "valid"]);
    expect(lowestBids(opened)).toEqual([id(1)]);
  });

  it("does not blame a supplier when this device cannot decrypt", async () => {
    const bid = await deliver(1, secret(50_000_000n));
    const broken = vi.spyOn(crypto.subtle, "decrypt").mockRejectedValue(new Error("no crypto"));
    await expect(openBids(network, rfq, [bid], [id(1)], buyer)).rejects.toThrow();
    broken.mockRestore();
  });

  it("never blames a supplier for a false signature or a key that is not a reader", async () => {
    const bids = [await deliver(1, secret(50_000_000n))];
    const everyone = [id(1)];
    await expect(openBids(network, rfq, bids, everyone, seed())).rejects.toThrow("does not open this bid");
    for (const drandSignature of [toHex(await closeSignature(20_000_000n)), rfq.drandSignature.slice(2)]) {
      await expect(openBids(network, { ...rfq, drandSignature }, bids, everyone, buyer)).rejects.toThrow("not drand's signature");
    }
  });

  it("marks nobody invalid on the word of one node", async () => {
    const keys = await deriveCompanyKeys(new Uint8Array(32).fill(5));
    const closed = { ...rfq, phase: "closed", buyerEncryptionKey: await encryptionKeyOf(keys.encryptionSeed), closesAt: new Date(), bond: 1n, invited: [id(1)] } as unknown as RfqView;
    const bid = await deliver(1, secret(50_000_000n), { readers: [closed.buyerEncryptionKey, network.auditorEncryptionKey, rfq.buyerEncryptionKey] });
    const node = (bids: BidView[], nodes: RfqReader[] = []) =>
      ({ rfq: () => Promise.resolve(closed), bids: () => Promise.resolve(bids), approvedSuppliers: () => Promise.resolve([id(1)]), nodes }) as unknown as RfqReader;
    const call = vi.fn();
    const lie = [{ ...bid, envelope: bid.envelope.slice(0, -1) }];
    const lying = node(lie, [node(lie), node([bid])]);
    const awarder = new Awarder(network, lying, { call } as unknown as ContractCaller);
    await expect(awarder.closeWithoutAward(keys, 9, vi.fn(), () => undefined)).rejects.toThrow("second node");
    expect(call).not.toHaveBeenCalled();
  });

  it("does not open before the contract has the signature", async () => {
    await expect(openBids(network, { ...rfq, drandSignature: null }, [], [], buyer)).rejects.toThrow("still sealed");
  });
});

describe("choosing the winner", () => {
  const bid = (n: number, price: bigint, standing: OpenedBid["standing"] = "valid"): OpenedBid => ({
    supplier: id(n),
    commitment: BigInt(n) * 7n,
    standing,
    secret: secret(price),
  });

  it("offers only the lowest valid price, and every one in a tie", () => {
    expect(lowestBids([bid(1, 9n), bid(2, 5n), bid(3, 5n), bid(4, 1n, "invalid"), bid(5, 1n, "removed")])).toEqual([id(2), id(3)]);
    expect(lowestBids([bid(4, 1n, "invalid")])).toEqual([]);
  });

  it("places each bid in its invitation slot and leaves out what does not count", () => {
    const inputs = awardInputs(testnet, [id(1), id(2), id(3)], [bid(3, 5n), bid(1, 1n, "invalid")], id(3));
    expect(inputs.cPay).toEqual(["7", "0", "21", ...Array<string>(7).fill("0")]);
    expect(inputs.valid?.slice(0, 3)).toEqual(["0", "0", "1"]);
    expect(inputs.price?.slice(0, 3)).toEqual(["0", "0", "5"]);
    expect(inputs.winner).toEqual(["2"]);
  });

  it("binds the proof to the sealed maximum, to award or to show that nothing fits", () => {
    const bids = [bid(1, 5n), bid(2, 9n)];
    const ceiling = { amount: 7n, salt: 3n };
    const commitment = [ceilingCommitment(7n, 3n).toString()];
    expect(awardInputs(testnet, [id(1), id(2)], bids, id(1), ceiling)).toMatchObject({ hasCeiling: ["1"], ceilingCommitment: commitment, ceiling: ["7"], ceilingSalt: ["3"], mode: ["0"] });
    expect(awardInputs(testnet, [id(1), id(2)], bids, null, ceiling)).toMatchObject({ hasCeiling: ["1"], ceilingCommitment: commitment, winner: ["0"], mode: ["1"] });
  });

  it("awards up to the maximum itself, and nothing above it", () => {
    expect(fitsCeiling([bid(1, 5n)], { amount: 5n, salt: 0n })).toBe(true);
    expect(fitsCeiling([bid(1, 5n)], { amount: 4n, salt: 0n })).toBe(false);
    expect(fitsCeiling([bid(1, 5n)], null)).toBe(true);
    expect(fitsCeiling([bid(1, 5n, "invalid")], null)).toBe(false);
  });
});

// The chain is a stand-in: both nodes give the same RFQ
describe("cancelling", async () => {
  const keys = await deriveCompanyKeys(new Uint8Array(32).fill(5));
  const base = { id: 9, phase: "open", closesAt: new Date(Date.now() + 3600_000), drandRound: 1n, bond: 1n, hasCeiling: false, buyer: id(5), requestHash: id(6), invited: [], winner: null } as unknown as RfqView;
  const cancel = async (seen: RfqView, now: RfqView, after = now) => {
    const call = vi.fn(() => Promise.resolve({ status: "confirmed", transaction: "tx" }));
    let reads = 0;
    const node = { rfq: () => Promise.resolve(reads++ < 2 ? now : after), bids: () => Promise.resolve([]) } as unknown as RfqReader;
    const reader = { nodes: [node, node] } as unknown as RfqReader;
    const result = await new Awarder(testnet, reader, { call } as unknown as ContractCaller).cancel(keys, seen, () => undefined).catch((error: unknown) => (error as AwardError).problem);
    return { result, calls: call.mock.calls as unknown[][] };
  };

  it("sends it while the RFQ is open, and also when the person already sees the prices", async () => {
    const { result, calls } = await cancel(base, base);
    expect(result).toBe("tx");
    expect(calls[0]?.[1]).toBe("cancel");
    const closed = { ...base, phase: "closed" } as const;
    expect((await cancel(closed, closed)).result).toBe("tx");
  });

  it("never turns a clean cancellation into one made with the prices in sight", async () => {
    const soon = { ...base, closesAt: new Date(Date.now() + 30_000) };
    expect(await cancel(soon, soon)).toEqual({ result: "too-late-to-cancel", calls: [] });
    expect(await cancel(base, { ...base, phase: "closed" })).toEqual({ result: "too-late-to-cancel", calls: [] });
    expect(await cancel(base, { ...base, phase: "awarded" })).toMatchObject({ calls: [] });
  });
});
