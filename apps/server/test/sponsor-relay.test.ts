import { PluginExecutionError } from "@openzeppelin/relayer-plugin-channels";
import {
  Account,
  authorizeInvocation,
  Contract,
  Keypair,
  nativeToScVal,
  SorobanDataBuilder,
  TransactionBuilder,
  xdr,
  type FeeBumpTransaction,
  type Transaction,
} from "@stellar/stellar-sdk";
import { testnet } from "@terna/client/network";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChannelsRelay, type Call, type Relay } from "../src/relay.ts";
import { SponsorRelay, type Chain } from "../src/sponsor-relay.ts";
import type { Sponsor } from "../src/sponsor.ts";

const sponsor = Keypair.random();
const func = (() => {
  const { body } = new Contract(testnet.rfqContract).call("pay", nativeToScVal(1n, { type: "u64" }));
  if (body.type !== "invokeHostFunction") throw new Error("not a call");
  return body.invokeHostFunctionOp.hostFunction;
})();
const call: Call = { func: func.toXdr("base64"), auth: [] };

// Stand-ins: no network in these tests. As on Stellar, a sequence number moves only when a ledger closes
let fee: bigint;
let sequence: bigint;
let opened: boolean;
let inFlight: FeeBumpTransaction[];
let applied: FeeBumpTransaction[];
let chain: Chain;
let sponsorAccounts: Sponsor;
let now: number;
let relay: SponsorRelay;

beforeEach(() => {
  vi.spyOn(console, "error").mockReturnValue();
  fee = 70_000_000n;
  sequence = 5n;
  opened = true;
  inFlight = [];
  applied = [];
  now = 0;
  chain = {
    getAccount: (id: string) => (opened ? Promise.resolve(new Account(id, String(sequence))) : Promise.reject(new Error("Account not found: " + id))),
    prepareTransaction: (draft: Transaction) => {
      const sorobanData = new SorobanDataBuilder().setResourceFee(fee - 2000n).build();
      return Promise.resolve(TransactionBuilder.cloneFrom(draft, { sorobanData }).build());
    },
    sendTransaction: (transaction: FeeBumpTransaction) => {
      inFlight.push(transaction);
      return Promise.resolve({ status: "PENDING", hash: hashOf(transaction), latestLedger: 1, latestLedgerCloseTime: 1 });
    },
    pollTransaction: (hash: string) => {
      for (const transaction of inFlight.splice(0)) {
        if (BigInt(transaction.innerTransaction.sequence) !== sequence + 1n) continue;
        sequence++;
        applied.push(transaction);
      }
      return Promise.resolve({ status: applied.some((transaction) => hashOf(transaction) === hash) ? "SUCCESS" : "NOT_FOUND" });
    },
  } as unknown as Chain;
  sponsorAccounts = { prepare: vi.fn(), confirm: vi.fn() };
  relay = new SponsorRelay(testnet, sponsor, sponsorAccounts, chain, () => now);
});
const hashOf = (transaction: FeeBumpTransaction) => Buffer.from(transaction.hash()).toString("hex");
const settle = () => vi.waitFor(() => { expect(inFlight).toHaveLength(0); });

describe("sponsor relay", () => {
  it("gets every call into the ledger when several arrive at once", async () => {
    const results = await Promise.all([relay.submit(call, "start"), relay.submit(call, "start"), relay.submit(call, "start")]);
    await settle();
    expect(applied.map((transaction) => ({ status: "sent", hash: hashOf(transaction) }))).toEqual(results);
    expect(applied.map(({ innerTransaction }) => innerTransaction.sequence)).toEqual(["6", "7", "8"]);
  });

  it("only pays from Terna's account, and calls from another one, always the same", async () => {
    await relay.submit(call, "start");
    await new SponsorRelay(testnet, sponsor, sponsorAccounts, chain, () => now).submit(call, "start");
    await settle();
    const [first, second] = applied;
    expect(first?.feeSource).toBe(sponsor.publicKey());
    expect(first?.innerTransaction.source).not.toBe(sponsor.publicKey());
    expect(second?.innerTransaction.source).toBe(first?.innerTransaction.source);
  });

  it("opens its own account the first time", async () => {
    opened = false;
    const { body } = new Contract(testnet.rfqContract).call("any");
    const opening = new TransactionBuilder(new Account(sponsor.publicKey(), "1"), { fee: "100", networkPassphrase: testnet.passphrase })
      .addOperation(new xdr.Operation({ sourceAccount: null, body }))
      .setTimeout(60)
      .build();
    sponsorAccounts.prepare = () => Promise.resolve({ status: "sign", transaction: opening.toXdr() });
    sponsorAccounts.confirm = (account, signature) => {
      opened = Keypair.fromPublicKey(account).verify(opening.hash(), signature);
      return Promise.resolve("opened");
    };
    expect((await relay.submit(call, "start")).status).toBe("sent");
  });

  it("does not count a refused call against the limit of the day", async () => {
    fee = 150_000_000n;
    const send = chain.sendTransaction;
    chain.sendTransaction = () => Promise.resolve({ status: "ERROR", hash: "", latestLedger: 1, latestLedgerCloseTime: 1 });
    for (let i = 0; i < 40; i++) expect((await relay.submit(call, "start")).status).toBe("refused");
    chain.sendTransaction = send;
    expect((await relay.submit(call, "start")).status).toBe("sent");
  });

  it("refuses a fee over the limit of one call or of the day", async () => {
    fee = 150_000_001n;
    expect(await relay.submit(call, "start")).toEqual({ status: "refused" });
    fee = 150_000_000n;
    for (let i = 0; i < 16; i++) expect((await relay.submit(call, "start")).status).toBe("sent");
    expect((await relay.submit(call, "start")).status).toBe("refused");
    // New RFQs and deposits never take what the purchases under way and Terna's own calls need
    expect((await relay.submit(call, "follow")).status).toBe("sent");
    expect((await relay.submit(call, "own")).status).toBe("sent");
    now = 24 * 3600 * 1000;
    expect((await relay.submit(call, "start")).status).toBe("sent");
  });

  it("refuses a call that would need the signature of Terna's own account", async () => {
    chain.prepareTransaction = (async () => {
      const entry = await authorizeInvocation({
        signer: sponsor,
        validUntilLedgerSeq: 10,
        invocation: new xdr.SorobanAuthorizedInvocation({
          function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
            (func as Extract<typeof func, { type: "hostFunctionTypeInvokeContract" }>).invokeContract,
          ),
          subInvocations: [],
        }),
        networkPassphrase: testnet.passphrase,
      });
      return { operations: [{ type: "invokeHostFunction", func, auth: [entry] }], fee: "1" };
    }) as unknown as Chain["prepareTransaction"];
    expect(await relay.submit(call, "start")).toEqual({ status: "refused" });
    expect(inFlight).toHaveLength(0);
    expect(applied).toHaveLength(0);
  });

  it("does not take a lost answer for a no, and waits for that call before the next", async () => {
    const send = chain.sendTransaction;
    chain.sendTransaction = async (transaction) => {
      await send(transaction);
      throw new Error("timeout");
    };
    expect(await relay.submit(call, "start")).toEqual({ status: "unknown" });
    chain.sendTransaction = send;
    expect((await relay.submit(call, "start")).status).toBe("sent");
    await settle();
    expect(applied).toHaveLength(2);
  });
});

it("passes a call from Channels to the backup only when the budget is spent", async () => {
  const backup = { submit: vi.fn<Relay["submit"]>(() => Promise.resolve({ status: "sent", hash: "bb" })) };
  const submitSorobanTransaction = vi.fn();
  const channels = new ChannelsRelay({ submitSorobanTransaction }, backup);
  // The message Channels answered on Testnet
  const spent = "Transaction fee (72163831 stroops) exceeds remaining budget (56278743 stroops).";
  submitSorobanTransaction.mockRejectedValueOnce(new PluginExecutionError(spent));
  expect(await channels.submit(call, "start")).toEqual({ status: "sent", hash: "bb" });
  submitSorobanTransaction.mockRejectedValueOnce(new PluginExecutionError("Simulation failed", { code: "SIMULATION_FAILED" }));
  expect(await channels.submit(call, "start")).toEqual({ status: "refused" });
  submitSorobanTransaction.mockRejectedValueOnce(new Error("timeout"));
  expect(await channels.submit(call, "start")).toEqual({ status: "unknown" });
  expect(backup.submit).toHaveBeenCalledTimes(1);
  expect(backup.submit).toHaveBeenCalledWith(call, "start");
});

it("says a call was refused only when it never reached the network", async () => {
  const backup = { submit: vi.fn() };
  const submitSorobanTransaction = vi.fn();
  const channels = new ChannelsRelay({ submitSorobanTransaction }, backup);
  const answerTo = (message: string, data?: unknown) => {
    submitSorobanTransaction.mockRejectedValueOnce(new PluginExecutionError(message, data));
    return channels.submit(call, "start");
  };
  const late = "Transaction wait timeout. It may still submit.";
  expect(await answerTo(late, { code: "WAIT_TIMEOUT", details: { id: "1", hash: "ab" } })).toEqual({ status: "sent", hash: "ab" });
  expect(await answerTo(late, { code: "WAIT_TIMEOUT", details: { id: "1", hash: null } })).toEqual({ status: "unknown" });
  expect(await answerTo("something new", { code: "A_CODE_OF_TOMORROW" })).toEqual({ status: "unknown" });
  expect(await answerTo("no code")).toEqual({ status: "unknown" });
  expect(await answerTo("Transaction failed", { code: "ONCHAIN_FAILED", details: { hash: "ab" } })).toEqual({ status: "sent", hash: "ab" });
  expect(await answerTo("All channel accounts in use", { code: "POOL_CAPACITY" })).toEqual({ status: "refused" });
  expect(backup.submit).not.toHaveBeenCalled();
});
