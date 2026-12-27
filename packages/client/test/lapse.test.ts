import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";
import { defaultChainInfo, roundAt } from "tlock-js";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { auditFromChain } from "../src/audit-report.ts";
import { auditorEncryptionSeed } from "../src/auditor-key.ts";
import { bidContext, sealBid } from "../src/bid-envelope.ts";
import { sealCeiling, type SealedCeiling } from "../src/ceiling.ts";
import * as drandModule from "../src/drand.ts";
import * as events from "../src/events.ts";
import { fromHex, toHex } from "../src/hex.ts";
import { History } from "../src/history.ts";
import { awardEnds, readLapse } from "../src/lapse.ts";
import { testnet } from "../src/network.ts";
import { noteCommitment } from "../src/poseidon2.ts";
import type { BidView, RfqView } from "../src/rfq.ts";
import { encryptionKeyOf } from "../src/sealed-box.ts";

const DAY = 24 * 3600_000;
const supplier = "aa".repeat(32);
const closesAt = new Date(Date.now() - 8 * DAY);
const since = vi.spyOn(events, "eventsSince");
const first = vi.spyOn(events, "firstEvent");
const remembers = vi.spyOn(events, "remembersSince");
type Event = Awaited<ReturnType<typeof events.eventsSince>>[number];
const change = (name: string, afterEnd: number) => {
  const ledgerClosedAt = new Date(awardEnds({ closesAt }).getTime() + afterEnd).toISOString();
  return { id: ledgerClosedAt, topic: [xdr.ScVal.scvSymbol(name)], ledgerClosedAt } as Event;
};

describe("whether a supplier was approved when time ran out", () => {
  const approved = async (now: boolean, changes: Event[], remembered = true) => {
    since.mockResolvedValue(changes);
    remembers.mockResolvedValue(remembered);
    const reader = { approvedSuppliers: () => Promise.resolve(now ? [supplier] : []) };
    return (await readLapse(new History(testnet), reader, { closesAt }, [{ supplier }])).approved.get(supplier);
  };

  it("follows what the operator did since", async () => {
    expect(await approved(true, [])).toBe(true);
    expect(await approved(false, [])).toBe(false);
    // The last change before the end decides, whatever came later
    const removed = change("supplier_removed", -1000);
    expect(await approved(false, [removed])).toBe(false);
    expect(await approved(true, [removed, change("supplier_added", 1000)])).toBe(false);
    expect(await approved(false, [removed, change("supplier_removed", 1000)])).toBe(false);
    expect(await approved(false, [change("supplier_removed", -2000), change("supplier_added", -1000), change("supplier_removed", 1000)])).toBe(true);
  });

  it("does not guess", async () => {
    // Removed in time and added back later, once the network forgot both
    expect(await approved(true, [], false)).toBeNull();
    expect(await approved(false, [], false)).toBeNull();
    // It may be a second removal of a supplier that was already out
    expect(await approved(false, [change("supplier_removed", 1000)])).toBeNull();
    expect(await approved(true, [change("supplier_added", 1000)])).toBeNull();
  });
});

// The signature comes from the real drand network, from its next server when one does not answer; the chain is a stand-in
describe("auditing an RFQ that ran out of time", { timeout: 20_000 }, () => {
  const viewKey = `0x${"07".repeat(32)}`;
  let network = testnet;
  let rfq: RfqView;
  let bids: BidView[];
  let names: string[];
  let sealed: SealedCeiling | null = null;
  const reader = {
    rfq: () => Promise.resolve(rfq),
    bids: () => Promise.resolve(bids),
    ceiling: () => Promise.resolve(sealed),
    supplierName: () => Promise.resolve("Acme"),
    approvedSuppliers: () => Promise.resolve(names),
  };
  const audit = async () => {
    const { result, files } = await auditFromChain(network, reader, viewKey, 9);
    return { verdict: result.verdict, findings: result.findings.map(({ kind }) => kind), files };
  };

  beforeAll(async () => {
    const buyer = crypto.getRandomValues(new Uint8Array(32));
    const round = BigInt(roundAt(closesAt.getTime() + 30_000, defaultChainInfo));
    const buyerKey = await encryptionKeyOf(buyer);
    network = { ...testnet, auditorEncryptionKey: await encryptionKeyOf(await auditorEncryptionSeed(viewKey)) };
    const secret = { price: 50_000_000n, noteKey: 1001n, blinding: 2002n, noteEncryptionKey: new Uint8Array(1216).fill(7) };
    const context = bidContext(network.rfqContract, 9, supplier);
    const envelope = await sealBid(secret, [buyerKey, network.auditorEncryptionKey], context, round, buyer);
    const commitment = `0x${noteCommitment(secret.price, secret.noteKey, secret.blinding).toString(16)}`;
    bids = [{ supplier, commitment, envelope, bond: "Held" }];
    rfq = {
      id: 9, phase: "opening", closesAt, drandRound: round, drandSignature: null, bond: 1n, hasCeiling: false, buyer: "bb".repeat(32),
      buyerEncryptionKey: buyerKey, invited: [supplier], winner: null, requestHash: "cc".repeat(32), bidCount: 1,
    };
  });
  beforeEach(() => {
    names = [supplier];
    since.mockResolvedValue([]);
    first.mockResolvedValue(null);
    remembers.mockResolvedValue(true);
    rfq = { ...rfq, phase: "opening" };
  });
  const expire = (expired: boolean) => {
    rfq = { ...rfq, phase: "void" };
    const value = nativeToScVal({ expired, invalid: [], delisted: [] }, { type: { expired: ["symbol", null], invalid: ["symbol", null], delisted: ["symbol", null] } });
    const topic = [xdr.ScVal.scvSymbol("rfq_void"), nativeToScVal(9n, { type: "u64" })];
    first.mockResolvedValue({ topic, value, txHash: "tx", ledgerClosedAt: new Date().toISOString() } as Event);
  };

  it("opens the bids itself when nobody closed the RFQ, and says why it is fraud", async () => {
    expect(await audit()).toEqual({ verdict: "fraud", findings: ["expired-with-valid-bids"], files: null });
  });

  it("writes the reason in both files once the contract says it expired", async () => {
    expire(true);
    const { verdict, files } = await audit();
    expect(verdict).toBe("fraud");
    for (const text of [files?.report, files?.record]) {
      expect(text).toContain('"outcome": "expired"');
      expect(text).toContain('"kind": "expired-with-valid-bids"');
      expect(text).toContain('"verdict": "FRAUD DETECTED"');
    }
    expect(files?.record).not.toContain("50000000");
  });

  it("reads the end of an RFQ from the server's copy once the network has forgotten it, and says so", async () => {
    expire(true);
    const event = await events.firstEvent(network, "", [], new Date());
    if (!event) throw new Error("no event");
    first.mockResolvedValue(null);
    remembers.mockResolvedValue(false);
    vi.spyOn(events, "memoryStart").mockResolvedValue(50);
    const [known, before] = [network, rfq];
    const signature = toHex(await drandModule.closeSignature(rfq.drandRound));
    const until = { now: 60 };
    const topics = event.topic.map((part) => part.toXdr("base64"));
    const kept = { id: "1", ledger: 40, closedAt: event.ledgerClosedAt, transaction: "tx", topics, value: event.value.toXdr("base64") };
    const real = globalThis.fetch;
    const ask = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname !== "copy.test") return real(input, init);
      const contract = url.searchParams.get("contract");
      const about = url.searchParams.get("about");
      const found = contract === network.rfqContract ? [kept].filter(({ topics }) => topics[1] === about) : [];
      return Promise.resolve(Response.json({ contract, since: new Date(0), until: until.now, events: found }));
    });
    try {
      expect(await audit()).toEqual({ verdict: "incomplete", findings: [], files: null });
      network = { ...known, archiveUrl: "https://copy.test" };
      const { result, files, copied } = await auditFromChain(network, reader, viewKey, 9);
      expect([result.verdict, copied]).toEqual(["fraud", true]);
      expect(files?.record).toContain('"outcome": "expired"');
      // A copy that stopped before the network's memory starts proves nothing about the supplier list
      until.now = 48;
      expect((await audit()).verdict).toBe("incomplete");

      // An award nobody paid: the silence of the pool's copy is what proves it
      const value = nativeToScVal({ winner: Buffer.from(fromHex(supplier)), invalid: [], delisted: [] }, { type: { winner: ["symbol"], invalid: ["symbol"], delisted: ["symbol"] } });
      Object.assign(kept, { topics: [xdr.ScVal.scvSymbol("rfq_awarded").toXdr("base64"), topics[1]], value: value.toXdr("base64") });
      rfq = { ...rfq, phase: "awarded", winner: supplier, closesAt: new Date(closesAt.getTime() - 7 * DAY), drandSignature: signature };
      kept.closedAt = closesAt.toISOString();
      const unpaid = async () => {
        const { result, files, copied } = await auditFromChain(network, reader, viewKey, 9);
        return [result.verdict, result.findings.map(({ kind }) => kind), files !== null, copied];
      };
      until.now = 60;
      expect(await unpaid()).toEqual(["fraud", ["unpaid"], true, true]);
      until.now = 48;
      expect(await unpaid()).toEqual(["incomplete", [], false, true]);
    } finally {
      rfq = before;
      network = known;
      ask.mockRestore();
    }
  });

  it("passes when the only bid was from a supplier removed in time", async () => {
    expire(true);
    names = [];
    const { verdict, files } = await audit();
    expect(verdict).toBe("pass");
    expect(files?.record).toContain('"verdict": "PASS"');
    expect(files?.record).toContain('"standing": "removed"');
  });

  it("does not call it fraud when no quote was within the maximum, and does not guess one it cannot open", async () => {
    const viewSeed = await auditorEncryptionSeed(viewKey);
    const readers = [rfq.buyerEncryptionKey, network.auditorEncryptionKey];
    const set = async (amount: bigint) => {
      sealed = await sealCeiling(amount, readers, network.rfqContract, rfq.requestHash, rfq.drandRound, viewSeed);
    };
    rfq = { ...rfq, hasCeiling: true };
    await set(49_999_999n);
    expect((await audit()).verdict).toBe("pass");
    await set(50_000_000n);
    expect((await audit()).findings).toEqual(["expired-with-valid-bids"]);
    sealed = { ...(sealed as unknown as SealedCeiling), commitment: 1n };
    expect((await audit()).verdict).toBe("incomplete");
    rfq = { ...rfq, hasCeiling: false };
  });

  it("fails instead of passing when drand does not answer", async () => {
    vi.spyOn(drandModule, "closeSignature").mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(audit()).rejects.toThrow("fetch failed");
  });

  it("asks the network about the supplier by its identity", async () => {
    await audit();
    const [, contract, topics, at] = since.mock.calls.at(-1) ?? [];
    expect(contract).toBe(network.rfqContract);
    expect(topics?.map((topic) => topic[1]?.toXdr("base64"))).toEqual(Array(2).fill(nativeToScVal(Buffer.from(fromHex(supplier))).toXdr("base64")));
    expect(at).toEqual(closesAt);
  });
});
