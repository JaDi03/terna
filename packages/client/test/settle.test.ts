import { Keypair, scValToNative, type xdr } from "@stellar/stellar-sdk";
import { defaultChainInfo, roundAt } from "tlock-js";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bidContext, sealBid } from "../src/bid-envelope.ts";
import type { CallResult, ContractCaller } from "../src/contract-call.ts";
import { closeSignature } from "../src/drand.ts";
import { toHex } from "../src/hex.ts";
import { companyId, deriveCompanyKeys, type CompanyKeys } from "../src/keys.ts";
import { testnet } from "../src/network.ts";
import { WitnessError } from "../src/nodes.ts";
import { noteCommitment } from "../src/poseidon2.ts";
import type { TernaServer } from "../src/server.ts";
import { notesToJoin, notesToPay, tidyNotes, notesToSpend, notesToTidy, PoolError, type Note, type PoolWallet } from "../src/private-pool.ts";
import type { BidView, RfqReader, RfqView } from "../src/rfq.ts";
import { encryptionKeyOf } from "../src/sealed-box.ts";
import { canTakeDeposit, Settler } from "../src/settle.ts";

const note = (amount: number, state: Partial<Note> = {}): Note => ({ id: String(amount), amount: BigInt(amount), spent: false, pending: false, ...state });
const amounts = (notes: Note[] | null) => notes?.map(({ amount }) => Number(amount));

describe("choosing notes", () => {
  it("spends the smallest note that is enough and the largest other one, or the two largest", () => {
    expect(amounts(notesToSpend([note(9), note(5), note(7)], 6n))).toEqual([7, 9]);
    expect(amounts(notesToSpend([note(9), note(5, { pending: true })], 6n))).toEqual([9]);
    expect(amounts(notesToSpend([note(3), note(5), note(4)], 9n))).toEqual([5, 4]);
    expect(() => notesToSpend([note(3), note(5), note(4)], 10n)).toThrow("too-many-notes");
    expect(() => notesToSpend([note(3), note(9, { spent: true }), note(9, { pending: true })], 4n)).toThrow("not-enough");
  });

  it("never lets two proofs of one payment go through", () => {
    const day = 24 * 3600 * 1000;
    const earlier = { notes: ["9"], madeAt: 0 };
    expect(amounts(notesToPay([note(5), note(9)], 5n, null))).toEqual([5, 9]);
    // The earlier proof may still go through: the same note, though a smaller one is enough
    expect(amounts(notesToPay([note(5), note(9)], 5n, earlier, 30 * day))).toEqual([9]);
    // Its note went elsewhere and the change was not found: the earlier proof is void
    expect(amounts(notesToPay([note(5), note(9, { spent: true })], 5n, earlier, 30 * day))).toEqual([5]);
    // No change to look for: the events decide while they last, then nobody can tell
    const exact = [note(9, { spent: true }), note(10)];
    expect(amounts(notesToPay(exact, 9n, earlier, 5 * day))).toEqual([10]);
    expect(() => notesToPay(exact, 9n, earlier, 7 * day)).toThrow("maybe-paid");
  });

  it("joins two at a time until one proof is enough", () => {
    let notes = [1, 2, 3, 4, 5].map((amount) => note(amount));
    let joins = 0;
    for (let pair = notesToJoin(notes, 15n); pair; pair = notesToJoin(notes, 15n)) {
      const total = pair.reduce((sum, { amount }) => sum + Number(amount), 0);
      notes = [...notes.filter((other) => !pair.includes(other)), note(total)];
      joins++;
    }
    expect(joins).toBe(3);
    expect(() => notesToJoin(notes, 16n)).toThrow("not-enough");
  });

  it("tidies only while the balance takes more than one proof, and never for tiny notes", () => {
    expect(amounts(notesToTidy([note(1), note(5), note(3)], 1n))).toEqual([5, 3]);
    expect(notesToTidy([note(1), note(5), note(3, { spent: true }), note(2, { pending: true })], 1n)).toBeNull();
    expect(notesToTidy([note(50), note(30), ...Array.from({ length: 40 }, () => note(1))], 10n)).toBeNull();
  });
});

it("lets each company take only its own deposit", () => {
  const closesAt = new Date("2026-12-01T00:00:00Z");
  const rfq = (phase: RfqView["phase"]) => ({ phase, buyer: "buyer", closesAt });
  const day = (n: number) => new Date(closesAt.getTime() + n * 24 * 3600 * 1000);
  const bid = (bond: BidView["bond"]) => ({ supplier: "supplier", bond });
  for (const phase of ["awarded", "paid", "void", "cancelled"] as const) {
    expect(canTakeDeposit(rfq(phase), bid("Held"), "supplier")).toBe(true);
    expect(canTakeDeposit(rfq(phase), bid("Held"), "buyer")).toBe(false);
  }
  expect(canTakeDeposit(rfq("closed"), bid("Held"), "supplier")).toBe(false);
  // A marked bid waits for the auditor, and goes back to its supplier after 14 days
  expect(canTakeDeposit(rfq("awarded"), bid("Invalid"), "buyer", day(20))).toBe(false);
  expect(canTakeDeposit(rfq("awarded"), bid("Invalid"), "supplier", day(13))).toBe(false);
  expect(canTakeDeposit(rfq("awarded"), bid("Invalid"), "supplier", day(14))).toBe(true);
  expect(canTakeDeposit(rfq("awarded"), bid("Confirmed"), "buyer")).toBe(true);
  expect(canTakeDeposit(rfq("awarded"), bid("Confirmed"), "supplier", day(20))).toBe(false);
  expect(canTakeDeposit(rfq("awarded"), bid("Refunded"), "supplier")).toBe(false);
});

// The envelope is sealed with the real drand network; chain and pool are stand-ins
describe("paying the winner", () => {
  const secret = { price: 50_000_000n, noteKey: 1001n, blinding: 2002n, noteEncryptionKey: new Uint8Array(1216).fill(7) };
  const ownNotice = new Uint8Array(1216).fill(1);
  let buyer: CompanyKeys;
  let winner: CompanyKeys;
  let rfq: RfqView;
  let bid: BidView;
  let answers: CallResult[];
  /** What the first node says that is not true. */
  let lie: { rfq?: Partial<RfqView>; bid?: BidView };
  const provePayment = vi.fn<PoolWallet["provePayment"]>();
  const wasPaid = vi.fn<PoolWallet["wasPaid"]>();
  const addNote = vi.fn<PoolWallet["addNote"]>();
  const proveJoin = vi.fn<PoolWallet["proveJoin"]>();
  const call = vi.fn<(contract: string, method: string, args: xdr.ScVal[], signer: Keypair) => Promise<CallResult>>();
  // Any XDR value: the stand-in contract does not read the proof
  const proof = { proof: "AAAAAQ==", extData: "AAAAAQ==" };
  const wallet = { noteEncryptionKey: ownNotice, provePayment, wasPaid, addNote, proveJoin, alone: (move: () => Promise<unknown>) => move() } as unknown as PoolWallet;
  const first = { rfq: () => Promise.resolve({ ...rfq, ...lie.rfq }), bids: () => Promise.resolve([lie.bid ?? bid]) };
  const second = { rfq: () => Promise.resolve(rfq), bids: () => Promise.resolve([bid]) };
  const settler = new Settler(
    testnet,
    { ...first, nodes: [first, second] } as unknown as RfqReader,
    { call } as unknown as ContractCaller,
    { openAccount: () => Promise.resolve() } as unknown as TernaServer,
  );

  beforeAll(async () => {
    [buyer, winner] = await Promise.all([1, 2].map((n) => deriveCompanyKeys(new Uint8Array(32).fill(n)))) as [CompanyKeys, CompanyKeys];
    const round = BigInt(roundAt(Date.now() - 60_000, defaultChainInfo));
    const supplier = companyId(winner);
    const [buyerKey, winnerKey] = (await Promise.all([buyer, winner].map((keys) => encryptionKeyOf(keys.encryptionSeed)))) as [string, string];
    const readers = [buyerKey, testnet.auditorEncryptionKey, winnerKey];
    const envelope = await sealBid(secret, readers, bidContext(testnet.rfqContract, 9, supplier), round, winner.encryptionSeed);
    const commitment = `0x${noteCommitment(secret.price, secret.noteKey, secret.blinding).toString(16)}`;
    bid = { supplier, commitment, envelope, bond: "Held" };
    rfq = {
      id: 9,
      phase: "awarded",
      closesAt: new Date(),
      drandRound: round,
      drandSignature: toHex(await closeSignature(round)),
      bond: 10_000_000n,
      hasCeiling: false,
      buyer: companyId(buyer),
      buyerEncryptionKey: buyerKey,
      invited: [supplier],
      winner: supplier,
      requestHash: "ab".repeat(32),
      bidCount: 1,
    };
  });

  beforeEach(() => {
    rfq = { ...rfq, phase: "awarded" };
    lie = {};
    answers = [{ status: "confirmed", transaction: "tx" }];
    provePayment.mockReset().mockResolvedValue(proof);
    wasPaid.mockReset().mockResolvedValue(false);
    addNote.mockReset().mockResolvedValue(true);
    proveJoin.mockReset().mockResolvedValue(null);
    call.mockReset().mockImplementation(() => Promise.resolve(answers.shift() ?? { status: "unknown" }));
  });
  const shown = () => ({ supplier: companyId(winner), price: secret.price });
  const pay = (seen = shown()) => settler.pay(buyer, wallet, 9, seen, () => undefined);

  it("makes no proof for a winner, a quote or a price that only one node gives", async () => {
    const forged = { ...secret, price: 900_000_000n, noteKey: 666n };
    const readers = [rfq.buyerEncryptionKey, testnet.auditorEncryptionKey, await encryptionKeyOf(winner.encryptionSeed)];
    const envelope = await sealBid(forged, readers, bidContext(testnet.rfqContract, 9, bid.supplier), rfq.drandRound, winner.encryptionSeed);
    const commitment = `0x${noteCommitment(forged.price, forged.noteKey, forged.blinding).toString(16)}`;
    lie = { bid: { ...bid, envelope, commitment } };
    await expect(pay()).rejects.toThrow("second node");
    lie = { rfq: { winner: "ee".repeat(32) } };
    await expect(pay()).rejects.toThrow("second node");
    lie = {};
    await expect(pay({ ...shown(), price: 1n })).rejects.toThrow("second node");
    await expect(pay({ ...shown(), supplier: "ee".repeat(32) })).rejects.toThrow("second node");
    expect(proveJoin).not.toHaveBeenCalled();
    expect(provePayment).not.toHaveBeenCalled();
  });

  it("pays exactly the note the winner committed to, from the buyer's account of this RFQ", async () => {
    expect(await pay()).toBe("tx");
    expect(provePayment).toHaveBeenCalledWith({ amount: secret.price, noteKey: 1001n, blinding: 2002n }, secret.noteEncryptionKey);
    const [contract, method, args, signer] = call.mock.calls[0] ?? [];
    expect([contract, method, args?.[0] && scValToNative(args[0])]).toEqual([testnet.rfqContract, "pay", 9n]);
    expect(signer?.publicKey()).toBe((await buyer.throwawayAccount("buy", rfq.requestHash)).publicKey());
  });

  it("joins small notes from accounts of their own, never from the RFQ's or the one that deposits", async () => {
    const join = (...notes: string[]) => ({ ...proof, notes, spent: () => Promise.resolve(true) });
    proveJoin.mockResolvedValueOnce(join("a", "b")).mockResolvedValueOnce(join("c", "d"));
    answers = ["join 1", "join 2", "tx"].map((transaction) => ({ status: "confirmed", transaction }));
    expect(await pay()).toBe("tx");
    expect(call.mock.calls.map(([contract, method]) => [contract, method])).toEqual([
      [testnet.poolContract, "transact"],
      [testnet.poolContract, "transact"],
      [testnet.rfqContract, "pay"],
    ]);
    const signers = call.mock.calls.map(([, , , signer]) => signer.publicKey());
    expect(new Set([...signers, buyer.account.publicKey()]).size).toBe(4);
    for (const [i, [, method, args]] of call.mock.calls.entries()) {
      if (method === "transact") expect(args[2] && scValToNative(args[2])).toBe(signers[i]);
    }
  });

  it("joins what is left over with no payment in sight, and tries again from the same account", async () => {
    const join = { ...proof, notes: ["a", "b"], spent: () => Promise.resolve(true) };
    const tidy = () => tidyNotes({ call } as unknown as ContractCaller, testnet, { openAccount: () => Promise.resolve() }, buyer, wallet);
    proveJoin.mockResolvedValueOnce(join);
    answers = [{ status: "refused", code: null }];
    await expect(tidy()).rejects.toThrow("refused");
    proveJoin.mockResolvedValueOnce(join);
    answers = [{ status: "confirmed", transaction: "join" }];
    await tidy();
    expect(proveJoin).toHaveBeenCalledWith(undefined);
    expect(new Set(call.mock.calls.map(([, , , signer]) => signer.publicKey())).size).toBe(1);
  });

  it("joins a few at a time, and lets a waiting movement in between", async () => {
    proveJoin.mockResolvedValue({ ...proof, notes: ["a", "b"], spent: () => Promise.resolve(true) });
    call.mockResolvedValue({ status: "confirmed", transaction: "join" });
    const alone = vi.fn((move: () => Promise<unknown>) => move());
    const queued = { ...wallet, alone } as unknown as PoolWallet;
    await tidyNotes({ call } as unknown as ContractCaller, testnet, { openAccount: () => Promise.resolve() }, buyer, queued);
    expect([alone.mock.calls.length, call.mock.calls.length]).toEqual([3, 3]);
  });

  it("does not take the word of one node for paid, before or after sending", async () => {
    lie = { rfq: { phase: "paid" } };
    await expect(pay()).rejects.toThrow("second node");
    expect(provePayment).not.toHaveBeenCalled();
    lie = {};
    answers = [];
    call.mockImplementationOnce(() => {
      lie = { rfq: { phase: "paid" } };
      return Promise.resolve({ status: "unknown" });
    });
    await expect(pay()).rejects.toThrow("unconfirmed");
  });

  it("does not hide the payment from the winner because two nodes did not agree", async () => {
    provePayment.mockRejectedValueOnce(new WitnessError());
    await expect(pay()).rejects.toThrow("second node");
    expect(provePayment).toHaveBeenCalledTimes(1);
  });

  it("still pays a winner whose notice key is broken", async () => {
    provePayment.mockRejectedValueOnce(new Error("bad key"));
    expect(await pay()).toBe("tx");
    expect(provePayment.mock.calls[1]).toEqual([{ amount: secret.price, noteKey: 1001n, blinding: 2002n }, ownNotice]);
  });

  it("does not retry a missing balance with another key", async () => {
    provePayment.mockRejectedValue(new PoolError("not-enough"));
    await expect(pay()).rejects.toThrow("not-enough");
    expect(provePayment).toHaveBeenCalledTimes(1);
  });

  it("proves again once when the pool moved, and then stops", async () => {
    answers = [{ status: "refused", code: null }, { status: "confirmed", transaction: "second" }];
    expect(await pay()).toBe("second");
    answers = [{ status: "refused", code: null }, { status: "refused", code: null }, { status: "confirmed", transaction: "third" }];
    await expect(pay()).rejects.toThrow("refused");
  });

  it("looks at the chain before anything else when nobody answers", async () => {
    answers = [{ status: "unknown" }];
    await expect(pay()).rejects.toThrow("unconfirmed");
    call.mockImplementation(() => {
      rfq = { ...rfq, phase: "paid" };
      return Promise.resolve({ status: "unknown" });
    });
    expect(await pay()).toBeNull();
    call.mockClear();
    expect(await pay()).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });

  it("never pays again when the first proof reached the pool without the contract", async () => {
    answers = [{ status: "refused", code: null }, { status: "confirmed", transaction: "twice" }];
    wasPaid.mockResolvedValue(true);
    expect(await pay()).toBeNull();
    expect(provePayment).toHaveBeenCalledTimes(1);
    // Another day: the wallet finds it before proving
    call.mockClear();
    provePayment.mockResolvedValue(null);
    expect(await pay()).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });

  it("does not retry when it cannot tell whether the payment is in the pool", async () => {
    answers = [{ status: "refused", code: null }, { status: "confirmed", transaction: "twice" }];
    wasPaid.mockRejectedValue(new Error("the network is down"));
    await expect(pay()).rejects.toThrow("unconfirmed");
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("gives the winner its note from its own envelope", async () => {
    rfq = { ...rfq, phase: "closed" };
    await settler.collectPayments(winner, wallet, [rfq]);
    expect(addNote).not.toHaveBeenCalled();
    rfq = { ...rfq, phase: "paid" };
    await settler.collectPayments(buyer, wallet, [rfq]);
    expect(addNote).not.toHaveBeenCalled();
    await settler.collectPayments(winner, wallet, [rfq]);
    expect(addNote).toHaveBeenCalledWith(secret.price, secret.blinding);
  });

  it("gives the winner a payment that went straight to the pool, and does not hide one it cannot find", async () => {
    await settler.collectPayments(winner, wallet, [rfq]);
    expect(addNote).toHaveBeenCalledWith(secret.price, secret.blinding);
    addNote.mockResolvedValue(false);
    // Awarded and not in the pool: it simply is not paid yet
    await settler.collectPayments(winner, wallet, [rfq]);
    rfq = { ...rfq, phase: "paid" };
    await expect(settler.collectPayments(winner, wallet, [rfq])).rejects.toThrow("some payments");
  });

  it("keeps collecting the other payments when one fails", async () => {
    rfq = { ...rfq, phase: "paid" };
    addNote.mockRejectedValueOnce(new Error("the network is down"));
    await expect(settler.collectPayments(winner, wallet, [rfq, rfq])).rejects.toThrow("some payments");
    expect(addNote).toHaveBeenCalledTimes(2);
  });
});
