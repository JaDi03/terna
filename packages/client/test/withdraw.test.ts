import { Keypair, scValToNative, StrKey, type xdr } from "@stellar/stellar-sdk";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { CallResult, ContractCaller } from "../src/contract-call.ts";
import { deriveCompanyKeys, type CompanyKeys } from "../src/keys.ts";
import { testnet } from "../src/network.ts";
import type { Note, PoolWallet } from "../src/private-pool.ts";
import type { TernaServer } from "../src/server.ts";
import { Withdrawer } from "../src/withdraw.ts";

// Chain, pool and server are stand-ins
const recipient = Keypair.random().publicKey();
const note = (id: string, amount: bigint): Note => ({ id, amount, spent: false, pending: false });
// Any XDR value: the stand-in pool does not read the proof
const proof = { proof: "AAAAAQ==", extData: "AAAAAQ==" };
let keys: CompanyKeys;
let notes: Note[];
let answers: CallResult[];
let trusted: string[];
let isDown: boolean;
const spent = vi.fn<() => Promise<boolean>>();
const proveJoin = vi.fn<PoolWallet["proveJoin"]>();
const proveSpend = vi.fn<PoolWallet["proveSpend"]>();
const openAccount = vi.fn<TernaServer["openAccount"]>();
const call = vi.fn<(contract: string, method: string, args: xdr.ScVal[], signer: Keypair) => Promise<CallResult>>();
const wallet = { notes: () => Promise.resolve(notes), proveJoin, proveSpend, alone: (move: () => Promise<unknown>) => move() } as unknown as PoolWallet;
const getLedgerEntries = (key: xdr.LedgerKey) => {
  if (isDown) return Promise.reject(new Error("the network is down"));
  if (key.type !== "trustline" || !trusted.includes(StrKey.encodeEd25519PublicKey(key.trustLine.accountId.ed25519.value))) return Promise.resolve({ entries: [] });
  return Promise.resolve({ entries: [{ val: { type: "trustline", value: { balance: 3n } } }] });
};
const withdrawer = new Withdrawer(
  testnet,
  { openAccount } as unknown as TernaServer,
  { call, rpc: { getLedgerEntries } } as unknown as ContractCaller,
);
const withdraw = (amount = 5n, to = recipient) => withdrawer.withdraw(keys, wallet, to, amount, () => undefined);
const signers = () => new Set(call.mock.calls.flatMap(([, , args, signer]) => [signer.publicKey(), args[2] && String(scValToNative(args[2]))]));

beforeAll(async () => {
  keys = await deriveCompanyKeys(new Uint8Array(32).fill(4));
});
beforeEach(() => {
  notes = [note("a", 9n), note("b", 7n)];
  answers = [{ status: "confirmed", transaction: "tx" }];
  isDown = false;
  trusted = [recipient, keys.account.publicKey()];
  spent.mockReset().mockResolvedValue(false);
  proveJoin.mockReset().mockResolvedValue(null);
  proveSpend.mockReset().mockResolvedValue({ ...proof, spent });
  openAccount.mockReset().mockResolvedValue(undefined);
  call.mockReset().mockImplementation(() => Promise.resolve(answers.shift() ?? { status: "unknown" }));
});

it("sends the exact amount to the exact address, from an account used for nothing else", async () => {
  expect(await withdraw()).toBe("tx");
  expect(proveSpend).toHaveBeenCalledWith(recipient, 5n);
  // The smallest note that is enough is the one spent, so it names the account
  expect(signers()).toEqual(new Set([(await keys.throwawayAccount("withdraw", "b")).publicKey()]));
});

it("joins small notes from another account, never from the one that withdraws or deposits", async () => {
  notes = [note("a", 3n), note("b", 2n), note("c", 1n)];
  proveJoin.mockImplementationOnce(() => {
    notes = [note("ab", 5n), note("c", 1n)];
    return Promise.resolve({ ...proof, notes: ["a", "b"], spent: () => Promise.resolve(true) });
  });
  answers.unshift({ status: "confirmed", transaction: "join" });
  expect(await withdraw(6n)).toBe("tx");
  expect(call).toHaveBeenCalledTimes(2);
  const accounts = await Promise.all([keys.throwawayAccount("join", "a,b"), keys.throwawayAccount("withdraw", "ab")]);
  expect(signers()).toEqual(new Set(accounts.map((account) => account.publicKey())));
});

it("refuses an address that cannot receive the money before anything is opened or sent", async () => {
  await expect(withdraw(5n, "not an address")).rejects.toThrow("bad-address");
  await expect(withdraw(5n, testnet.rfqContract)).rejects.toThrow("bad-address");
  await expect(withdraw(5n, Keypair.random().publicKey())).rejects.toThrow("cannot-receive");
  await expect(withdraw(5n, testnet.usdc.issuer)).rejects.toThrow("cannot-receive");
  await expect(withdraw(17n)).rejects.toThrow("not-enough");
  expect(openAccount).not.toHaveBeenCalled();
  expect(call).not.toHaveBeenCalled();
});

it("does not take a network that is down for an address that cannot receive", async () => {
  isDown = true;
  await expect(withdraw()).rejects.toThrow("the network is down");
});

it("warns about what would connect the withdrawal with the company", async () => {
  expect(await withdrawer.review(keys, wallet, recipient, 5n)).toEqual([]);
  expect(await withdrawer.review(keys, wallet, keys.account.publicKey(), 9n)).toEqual(["own-account", "same-amount"]);
  // A deposit joined with the rest since then was public all the same
  notes = [{ ...note("a", 100n), spent: true }, { ...note("b", 5000n), spent: true }, note("ab", 5100n)];
  expect(await withdrawer.review(keys, wallet, recipient, 5000n)).toEqual(["same-amount"]);
});

it("proves again once when the pool moved, and then stops", async () => {
  answers = [{ status: "refused", code: null }, { status: "confirmed", transaction: "second" }];
  expect(await withdraw()).toBe("second");
  answers = [{ status: "refused", code: null }, { status: "refused", code: null }, { status: "confirmed", transaction: "third" }];
  await expect(withdraw()).rejects.toThrow("refused");
});

it("never sends twice when nobody answers", async () => {
  answers = [{ status: "unknown" }];
  await expect(withdraw()).rejects.toThrow("unconfirmed");
  expect(call).toHaveBeenCalledTimes(1);
  // Asked again, and the first one did go through
  spent.mockResolvedValue(true);
  expect(await withdraw()).toBeNull();
  expect(call).toHaveBeenCalledTimes(1);
  // That one is settled: from here on it is another withdrawal
  spent.mockResolvedValue(false);
  answers = [{ status: "confirmed", transaction: "second" }];
  expect(await withdraw()).toBe("second");
});

it("does not send again while it cannot tell whether the first one went through", async () => {
  answers = [{ status: "expired" }];
  spent.mockRejectedValue(new TypeError("fetch failed"));
  await expect(withdraw()).rejects.toThrow("unconfirmed");
  await expect(withdraw()).rejects.toThrow("unconfirmed");
  expect(call).toHaveBeenCalledTimes(1);
});

it("sends again once the first one can no longer go in", async () => {
  answers = [{ status: "expired" }, { status: "confirmed", transaction: "second" }];
  expect(await withdraw()).toBe("second");
});
