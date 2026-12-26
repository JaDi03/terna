import { scValToNative, type Keypair, type xdr } from "@stellar/stellar-sdk";
import { defaultChainInfo, roundAt } from "tlock-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallResult, ContractCaller } from "../src/contract-call.ts";
import { companyId, deriveCompanyKeys, type CompanyKeys } from "../src/keys.ts";
import { testnet } from "../src/network.ts";
import type { PoolWallet } from "../src/private-pool.ts";
import type { BidView, RfqReader, RfqView } from "../src/rfq.ts";
import { encryptionKeyOf } from "../src/sealed-box.ts";
import type { TernaServer } from "../src/server.ts";
import { BidSubmitter } from "../src/submit-bid.ts";

const closesAt = new Date(Math.ceil(Date.now() / 1000) * 1000 + 10 * 60_000);
const PRICE = 50_000_000n;
// Any XDR value: the stand-in contracts do not read the proof
const proof = { proof: "AAAAAQ==", extData: "AAAAAQ==" };

let supplier: CompanyKeys;
let rfq: RfqView;
/** What each node says, the witness second. */
let nodes: [RfqView, RfqView | Error];
let bids: BidView[];
/** Bids that only the first node says the contract holds. */
let lie: BidView[];
let answers: CallResult[];
let steps: string[];
let signers: string[];
const spent = vi.fn<() => Promise<boolean>>();
const proveJoin = vi.fn<PoolWallet["proveJoin"]>();
const joinOnce = { ...proof, notes: ["a", "b"], spent: () => Promise.resolve(true) };

const nodeOf = (at: 0 | 1, alone: RfqReader[] = []) =>
  ({
    nodes: alone,
    rfq: () => {
      const said = nodes[at];
      return said instanceof Error ? Promise.reject(said) : Promise.resolve(said);
    },
    bids: () => Promise.resolve(at === 0 ? [...bids, ...lie] : bids),
  }) as unknown as RfqReader;
const wallet = {
  noteKey: 1001n,
  noteEncryptionKey: new Uint8Array(1216).fill(7),
  proveJoin,
  alone: (move: () => Promise<unknown>) => move(),
  proveSpend: () => Promise.resolve({ ...proof, spent }),
} as unknown as PoolWallet;
const call = (_contract: string, method: string, args: xdr.ScVal[], signer: Keypair): Promise<CallResult> => {
  steps.push(method);
  signers.push(signer.publicKey());
  if (method === "transact" && args[2]) signers.push(String(scValToNative(args[2])));
  return Promise.resolve((method === "submit_bid" ? answers.shift() : undefined) ?? { status: "confirmed", transaction: "tx" });
};
const openAccount = () => {
  steps.push("openAccount");
  return Promise.resolve();
};
const submitter = new BidSubmitter(
  testnet,
  { openAccount } as unknown as TernaServer,
  { call } as unknown as ContractCaller,
  nodeOf(0, [nodeOf(0), nodeOf(1)]),
);
const submit = (price = PRICE, from = wallet) => submitter.submit(supplier, from, rfq, price, () => undefined);

beforeEach(async () => {
  supplier = await deriveCompanyKeys(new Uint8Array(32).fill(3));
  rfq = {
    id: 9,
    phase: "open",
    closesAt,
    drandRound: BigInt(roundAt(closesAt.getTime() + 30_000, defaultChainInfo)),
    invited: [companyId(supplier)],
    buyer: "ab".repeat(32),
    buyerEncryptionKey: await encryptionKeyOf(new Uint8Array(32).fill(4)),
    requestHash: "cd".repeat(32),
    hasCeiling: false,
    bond: 10_000_000n,
  } as RfqView;
  nodes = [rfq, rfq];
  bids = [];
  lie = [];
  answers = [];
  steps = [];
  signers = [];
  spent.mockReset().mockResolvedValue(false);
  proveJoin.mockReset().mockResolvedValue(null);
});

// The envelope is sealed with the real drand network; chain, pool and server are stand-ins
it("joins small notes from an account of their own, once Terna keeps its reserve", async () => {
  proveJoin.mockResolvedValueOnce(joinOnce);
  expect(await submit()).toBe("tx");
  expect(steps).toEqual(["openAccount", "openAccount", "transact", "submit_bid"]);
  const [join, rfq] = await Promise.all([supplier.throwawayAccount("join", "a,b"), supplier.throwawayAccount("bid", "9")]);
  expect(signers).toEqual([join.publicKey(), join.publicKey(), rfq.publicKey()]);
});

it("refuses a price or a key that would make the bid invalid, before anything leaves", async () => {
  for (const price of [0n, testnet.minAmount - 1n, testnet.maxAmount + 1n]) {
    await expect(submit(price)).rejects.toThrow("bad-price");
  }
  await expect(submit(PRICE, { ...wallet, noteEncryptionKey: new Uint8Array(32) })).rejects.toThrow("cannot encrypt");
  expect(steps).toEqual([]);
});

describe("a node that lies", () => {
  const changes: [string, Partial<RfqView>][] = [
    ["the buyer's key", { buyerEncryptionKey: "ee".repeat(32) }],
    ["the round", { drandRound: 1n }],
    ["the deadline", { closesAt: new Date(closesAt.getTime() + 3600_000) }],
    ["what is being bought", { requestHash: "ee".repeat(32) }],
    ["the deposit", { bond: 20_000_000n }],
  ];

  it.each(changes)("gets no price by changing %s", async (_what, change) => {
    const lie = { ...rfq, ...change };
    // The page was drawn with the same lie
    nodes = [lie, rfq];
    await expect(submitter.submit(supplier, wallet, lie, PRICE, () => undefined)).rejects.toThrow("second node");
    // Or it lies only now
    await expect(submit()).rejects.toThrow("second node");
    // Or it lied to the page and tells the truth now
    nodes = [rfq, rfq];
    await expect(submitter.submit(supplier, wallet, lie, PRICE, () => undefined)).rejects.toThrow("second node");
    expect(steps).toEqual([]);
  });

  it("gets no price with a round before the deadline, even if both nodes lie", async () => {
    const lie = { ...rfq, drandRound: 1n };
    nodes = [lie, lie];
    await expect(submitter.submit(supplier, wallet, lie, PRICE, () => undefined)).rejects.toThrow("second node");
    expect(steps).toEqual([]);
  });

  it("does not pass for an honest one when no second node answers", async () => {
    nodes = [rfq, new Error("down")];
    await expect(submit()).rejects.toThrow("second node");
    expect(steps).toEqual([]);
  });
});

describe("a quote the contract refuses", () => {
  const refused: CallResult = { status: "refused", code: null };

  it("is tried once more, and then the deposit is still there", async () => {
    answers = [refused, refused];
    await expect(submit()).rejects.toThrow("refused");
    expect(steps.filter((step) => step === "submit_bid")).toHaveLength(2);
  });

  it("is not tried again when its deposit already left", async () => {
    answers = [refused];
    spent.mockResolvedValue(true);
    await expect(submit()).rejects.toThrow("deposit-alone");
    expect(steps.filter((step) => step === "submit_bid")).toHaveLength(1);
  });

  it("is not called delivered on the word of one node", async () => {
    answers = [refused];
    spent.mockImplementation(() => Promise.resolve(false));
    lie = [{ supplier: companyId(supplier), commitment: "0x1", envelope: new Uint8Array(1), bond: "Held" }];
    await expect(submit()).rejects.toThrow("second node");
    expect(steps).not.toContain("submit_bid");
  });

  it("is never called refused when nobody can tell where the deposit is", async () => {
    answers = [refused];
    spent.mockRejectedValue(new Error("down"));
    await expect(submit()).rejects.toThrow("unconfirmed");
  });
});
