import { Account, Keypair, StrKey, TransactionBuilder, type FeeBumpTransaction, type Transaction, type xdr } from "@stellar/stellar-sdk";
import { testnet } from "@terna/client/network";
import { beforeEach, expect, it } from "vitest";
import { StellarSponsor, type SponsorChain } from "../src/sponsor.ts";

const payer = Keypair.random();

// A stand-in for the network that keeps its rules: one transaction of an account in each ledger, in order,
// and every account an operation acts for has to sign
let sequences: Map<string, bigint>;
let inFlight: FeeBumpTransaction[];
let done: Set<string>;
let down: boolean;
let sponsor: StellarSponsor;

const hashOf = (transaction: FeeBumpTransaction) => Buffer.from(transaction.hash()).toString("hex");
const isSignedBy = (transaction: Transaction, account: string) =>
  transaction.signatures.some((one) => Keypair.fromPublicKey(account).verify(transaction.hash(), one.signature.value));

function closeLedger() {
  const busy = new Set<string>();
  for (const paid of inFlight.splice(0)) {
    const { innerTransaction: inner } = paid;
    const sequence = sequences.get(inner.source);
    const signers = new Set([inner.source, ...inner.operations.map((operation) => operation.source ?? inner.source)]);
    if (busy.has(inner.source) || sequence === undefined || BigInt(inner.sequence) !== sequence + 1n) continue;
    if (paid.feeSource !== payer.publicKey() || ![...signers].every((account) => isSignedBy(inner, account))) continue;
    busy.add(inner.source);
    sequences.set(inner.source, sequence + 1n);
    for (const operation of inner.operations) if (operation.type === "createAccount") sequences.set(operation.destination, 100n);
    done.add(hashOf(paid));
  }
}

const chain = {
  getAccount: (id: string) => Promise.resolve(new Account(id, String(sequences.get(id)))),
  getLedgerEntries: (key: xdr.LedgerKey) => {
    if (down) return Promise.reject(new Error("the network is down"));
    if (key.type !== "account") return Promise.resolve({ entries: [] });
    const { accountId } = key.account;
    return Promise.resolve({ entries: sequences.has(StrKey.encodeEd25519PublicKey(accountId.ed25519.value)) ? [{}] : [] });
  },
  sendTransaction: (transaction: FeeBumpTransaction) => {
    inFlight.push(transaction);
    return Promise.resolve({ status: "PENDING", hash: hashOf(transaction) });
  },
  pollTransaction: async (hash: string) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    closeLedger();
    return { status: done.has(hash) ? "SUCCESS" : "FAILED" };
  },
} as unknown as SponsorChain;

beforeEach(() => {
  sequences = new Map([[payer.publicKey(), 1n]]);
  inFlight = [];
  done = new Set();
  down = false;
  sponsor = new StellarSponsor(testnet, payer, chain);
});

async function prepare(company: Keypair) {
  const answer = await sponsor.prepare(company.publicKey(), false);
  if (answer.status !== "sign") throw new Error("already open");
  const transaction = TransactionBuilder.fromXdr(answer.transaction, testnet.passphrase);
  expect(transaction.signatures).toHaveLength(0);
  return () => sponsor.confirm(company.publicKey(), company.sign(transaction.hash()));
}

it("opens accounts for ten companies at the same moment", async () => {
  const companies = Array.from({ length: 10 }, () => Keypair.random());
  const confirms = await Promise.all(companies.map(prepare));
  expect(await Promise.all(confirms.map((confirm) => confirm()))).toEqual(Array(10).fill("opened"));
  expect(companies.every((company) => sequences.has(company.publicKey()))).toBe(true);
  expect(await sponsor.prepare(companies[0]?.publicKey() ?? "", false)).toEqual({ status: "exists" });
});

it("is not held up by requests that nobody signs", async () => {
  for (let i = 0; i < 25; i++) await prepare(Keypair.random());
  expect(await (await prepare(Keypair.random()))()).toBe("opened");
});

it("asks for another try when a second tab took the place of the first", async () => {
  const company = Keypair.random();
  const first = await prepare(company);
  const second = await prepare(company);
  expect(await first()).toBe("retry");
  expect(await second()).toBe("opened");
});

it("does not take a network that is down for an account that does not exist", async () => {
  down = true;
  await expect(sponsor.prepare(Keypair.random().publicKey(), false)).rejects.toThrow("the network is down");
  down = false;
  expect(await (await prepare(Keypair.random()))()).toBe("opened");
});
