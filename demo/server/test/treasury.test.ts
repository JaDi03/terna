import { Account, Keypair, xdr, type Transaction } from "@stellar/stellar-sdk";
import { testnet } from "@terna/client";
import { beforeEach, expect, it } from "vitest";
import { StellarTreasury, type TreasuryChain } from "../src/treasury.ts";

const keypair = Keypair.random();
const company = Keypair.random().publicKey();

// A stand-in for the network: the company's balance, what was sent and how it ended
let balance: bigint | null;
let sent: Transaction[];
let ending: string;
let inFlight: number;
let most: number;
let treasury: StellarTreasury;

const chain = {
  getAccount: (id: string) => Promise.resolve(new Account(id, String(sent.length))),
  getLedgerEntries: () =>
    Promise.resolve({ entries: balance === null ? [] : [{ val: { type: "trustline", value: { balance } } as unknown as xdr.LedgerEntryData }] }),
  sendTransaction: (transaction: Transaction) => {
    sent.push(transaction);
    most = Math.max(most, ++inFlight);
    return ending === "down" ? Promise.reject(new Error("no answer")) : Promise.resolve({ status: "PENDING", hash: "ab" });
  },
  pollTransaction: async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight--;
    return { status: ending };
  },
} as unknown as TreasuryChain;

beforeEach(() => {
  balance = 0n;
  sent = [];
  ending = "SUCCESS";
  inFlight = 0;
  most = 0;
  treasury = new StellarTreasury(testnet, keypair, chain);
});

it("sends test USDC to the account it is given, signed", async () => {
  expect(await treasury.send(company, 400_000_000n)).toEqual({ status: "sent", hash: "ab" });
  const [transaction] = sent;
  const [operation] = transaction?.operations ?? [];
  expect(operation).toMatchObject({ type: "payment", destination: company, amount: "40.0000000" });
  expect(operation?.type === "payment" && operation.asset.toString()).toBe(`${testnet.usdc.code}:${testnet.usdc.issuer}`);
  expect(keypair.verify(transaction?.hash() ?? new Uint8Array(), transaction?.signatures[0]?.signature.value ?? new Uint8Array())).toBe(true);
});

it("sends nothing to an account that already has it, or that cannot hold USDC", async () => {
  balance = 400_000_000n;
  expect(await treasury.send(company, 400_000_000n)).toEqual({ status: "ready" });
  balance = null;
  expect(await treasury.send(company, 400_000_000n)).toEqual({ status: "refused" });
  expect(sent).toHaveLength(0);
});

it("says it does not know when the network does not answer", async () => {
  ending = "down";
  expect(await treasury.send(company, 1n)).toEqual({ status: "unknown" });
  ending = "NOT_FOUND";
  expect(await treasury.send(company, 1n)).toEqual({ status: "unknown" });
  ending = "FAILED";
  expect(await treasury.send(company, 1n)).toEqual({ status: "refused" });
});

it("sends one at a time", async () => {
  await Promise.all([treasury.send(company, 1n), treasury.send(company, 1n), treasury.send(company, 1n)]);
  expect(sent).toHaveLength(3);
  expect(most).toBe(1);
});
