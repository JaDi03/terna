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
import { fromHex } from "../src/hex.ts";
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
const change = (name: string, afterEnd: number) =>
  ({ topic: [xdr.ScVal.scvSymbol(name)], ledgerClosedAt: new Date(awardEnds({ closesAt }).getTime() + afterEnd).toISOString() }) as Event;

describe("whether a supplier was approved when time ran out", () => {
  const approved = async (now: boolean, changes: Event[], remembered = true) => {
    since.mockResolvedValue(changes);
    remembers.mockResolvedValue(remembered);
    const reader = { approvedSuppliers: () => Promise.resolve(now ? [supplier] : []) };
    return (await readLapse(testnet, reader, { closesAt }, [{ supplier }])).approved.get(supplier);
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
