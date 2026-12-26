import { Keypair, nativeToScVal, rpc, scValToNative, StrKey, type xdr } from "@stellar/stellar-sdk";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallResult, ContractCaller } from "../src/contract-call.ts";
import { eventsSince } from "../src/events.ts";
import { deriveCompanyKeys, type CompanyKeys } from "../src/keys.ts";
import { testnet } from "../src/network.ts";
import type { Note, PoolWallet } from "../src/private-pool.ts";
import type { TernaServer } from "../src/server.ts";
import { Withdrawer } from "../src/withdraw.ts";

// Chain, pool and server are stand-ins
vi.mock("../src/events.ts", () => ({ eventsSince: vi.fn() }));
const recipient = Keypair.random().publicKey();
const note = (id: string, amount: bigint): Note => ({ id, amount, spent: false, pending: false });
// Any XDR value: the stand-in pool does not read the proof
const proof = { proof: "AAAAAQ==", extData: "AAAAAQ==" };
/** The last ledger that takes what the stand-in caller signs. */
const LAST_LEDGER = 124;
let keys: CompanyKeys;
let notes: Note[];
let answers: CallResult[];
let trusted: string[];
let isDown: boolean;
const spent = vi.fn<() => Promise<boolean>>();
const proveJoin = vi.fn<PoolWallet["proveJoin"]>();
const proveSpend = vi.fn<PoolWallet["proveSpend"]>();
const openAccount = vi.fn<TernaServer["openAccount"]>();
const call = vi.fn<ContractCaller["call"]>();
/** What the browser keeps, whatever page is open. */
const kept = new Map<string, string>();
const store = {
  getItem: (name: string) => kept.get(name) ?? null,
  setItem: (name: string, value: string) => void kept.set(name, value),
  removeItem: (name: string) => void kept.delete(name),
};
const wallet = { notes: () => Promise.resolve(notes), proveJoin, proveSpend, alone: (move: () => Promise<unknown>) => move() } as unknown as PoolWallet;
const getLedgerEntries = (key: xdr.LedgerKey) => {
  if (isDown) return Promise.reject(new Error("the network is down"));
  if (key.type !== "trustline" || !trusted.includes(StrKey.encodeEd25519PublicKey(key.trustLine.accountId.ed25519.value))) return Promise.resolve({ entries: [] });
  return Promise.resolve({ entries: [{ val: { type: "trustline", value: { balance: 3n } } }] });
};
const openPage = () =>
  new Withdrawer(
    testnet,
    { openAccount } as unknown as TernaServer,
    { call, rpc: { getLedgerEntries, getLatestLedger: () => Promise.resolve({ sequence: 100 }) } } as unknown as ContractCaller,
    () => store,
  );
let withdrawer = openPage();
const withdraw = (amount = 5n, to = recipient) => withdrawer.withdraw(keys, wallet, to, amount, () => undefined);
const send = (amount = 5n, to = recipient) => withdrawer.send(keys, to, amount, () => undefined);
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
  kept.clear();
  withdrawer = openPage();
  call.mockReset().mockImplementation((_contract, _method, _args, _signer, onStage, onSigned) => {
    onSigned?.(LAST_LEDGER);
    onStage("sending");
    onStage("confirming");
    return Promise.resolve(answers.shift() ?? { status: "unknown" });
  });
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

describe("straight from the deposit address", () => {
  const transfer = (txHash: string, amount: bigint, ledger = 101) =>
    ({ txHash, ledger, value: nativeToScVal(amount, { type: "i128" }) }) as unknown as rpc.Api.EventResponse;
  /** What each of the two nodes says it saw. */
  const seen = (...nodes: rpc.Api.EventResponse[][]) => {
    vi.mocked(eventsSince).mockReset();
    for (const events of nodes) vi.mocked(eventsSince).mockResolvedValueOnce(events);
  };
  const ledger = vi.spyOn(rpc.Server.prototype, "getLatestLedger");
  const nodesAt = (sequence: number) => ledger.mockResolvedValue({ sequence } as rpc.Api.GetLatestLedgerResponse);
  beforeEach(() => {
    seen();
    nodesAt(200);
  });

  it("sends the exact amount of USDC to the exact address, without touching the private balance", async () => {
    expect(await send()).toBe("tx");
    const [contract, method, args, signer] = call.mock.calls[0] ?? [];
    expect([contract, method]).toEqual([testnet.usdcContract, "transfer"]);
    expect(args?.map((arg) => scValToNative(arg) as unknown)).toEqual([keys.account.publicKey(), recipient, 5n]);
    expect(signer?.publicKey()).toBe(keys.account.publicKey());
    expect(proveSpend).not.toHaveBeenCalled();
    expect(openAccount).not.toHaveBeenCalled();
  });

  it("refuses an address that cannot receive it, and its own", async () => {
    await expect(send(5n, "not an address")).rejects.toThrow("bad-address");
    await expect(send(5n, testnet.poolContract)).rejects.toThrow("bad-address");
    await expect(send(5n, Keypair.random().publicKey())).rejects.toThrow("cannot-receive");
    await expect(send(5n, testnet.usdc.issuer)).rejects.toThrow("cannot-receive");
    await expect(send(5n, keys.account.publicKey())).rejects.toThrow("own-address");
    expect(call).not.toHaveBeenCalled();
  });

  it("says no money moved only when the network said no", async () => {
    answers = [{ status: "refused", code: 10 }];
    await expect(send()).rejects.toThrow("refused");
    expect(eventsSince).not.toHaveBeenCalled();
  });

  it("finds the transfer that went in without anyone seeing it", async () => {
    answers = [{ status: "expired" }];
    seen([transfer("tx", 5n)], [transfer("tx", 5n)]);
    expect(await send()).toBe("tx");
  });

  it("does not take an earlier transfer, or one of another amount, for this one", async () => {
    answers = [{ status: "expired" }];
    const others = [transfer("earlier", 5n, 100), transfer("other", 6n)];
    seen(others, others);
    await expect(send()).rejects.toThrow("refused");
  });

  it("never sends twice while two nodes do not say how the first one ended", async () => {
    answers = [{ status: "unknown" }];
    await expect(send()).rejects.toThrow("unconfirmed");
    seen([transfer("tx", 5n)], []);
    await expect(send()).rejects.toThrow("unconfirmed");
    vi.mocked(eventsSince).mockRejectedValue(new TypeError("fetch failed"));
    await expect(send()).rejects.toThrow("unconfirmed");
    seen([transfer("tx", 5n)], [transfer("tx", 5n)]);
    expect(await send()).toBe("tx");
    expect(call).toHaveBeenCalledTimes(1);
    // That one is settled: from here on it is another withdrawal
    answers = [{ status: "confirmed", transaction: "second" }];
    expect(await send()).toBe("second");
  });

  it("sends again only once the first one can no longer go in", async () => {
    answers = [{ status: "unknown" }, { status: "confirmed", transaction: "second" }];
    await expect(send()).rejects.toThrow("unconfirmed");
    nodesAt(LAST_LEDGER);
    seen([], []);
    await expect(send()).rejects.toThrow("unconfirmed");
    expect(call).toHaveBeenCalledTimes(1);
    nodesAt(200);
    seen([], []);
    expect(await send()).toBe("second");
  });

  it("does not send twice when the page is loaded again, or from another tab, while the first one is on its way", async () => {
    let end: (result: CallResult) => void = vi.fn();
    call.mockImplementationOnce((_contract, _method, _args, _signer, _onStage, onSigned) => {
      onSigned?.(LAST_LEDGER);
      return new Promise((resolve) => {
        end = resolve;
      });
    });
    const first = send();
    await vi.waitFor(() => { expect(kept.size).toBe(1); });
    const reloaded = openPage();
    expect(reloaded.pendingSend(keys)).toEqual({ recipient, amount: 5n });
    nodesAt(105);
    seen([], []);
    await expect(reloaded.send(keys, recipient, 5n, () => undefined)).rejects.toThrow("unconfirmed");
    seen([], []);
    await expect(reloaded.send(keys, recipient, 6n, () => undefined)).rejects.toThrow("unconfirmed");
    seen([transfer("tx", 5n)], [transfer("tx", 5n)]);
    expect(await reloaded.finishSend(keys, () => undefined)).toBe("tx");
    expect(call).toHaveBeenCalledTimes(1);
    end({ status: "confirmed", transaction: "tx" });
    expect(await first).toBe("tx");
    expect(reloaded.pendingSend(keys)).toBeNull();
  });

  it("waits after a reload until the transfer can no longer go in, and only then says it did not", async () => {
    answers = [{ status: "unknown" }];
    await expect(send()).rejects.toThrow("unconfirmed");
    vi.useFakeTimers();
    try {
      vi.mocked(eventsSince).mockReset().mockResolvedValue([]);
      nodesAt(110);
      const end = openPage().finishSend(keys, () => undefined).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(withdrawer.pendingSend(keys)).not.toBeNull();
      nodesAt(200);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await end).toMatchObject({ problem: "refused" });
      expect(withdrawer.pendingSend(keys)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds the next one after a transfer that failed on the ledger, while its signature works", async () => {
    answers = [{ status: "refused", code: null }, { status: "confirmed", transaction: "second" }];
    await expect(send()).rejects.toThrow("refused");
    nodesAt(110);
    seen([], []);
    await expect(send()).rejects.toThrow("unconfirmed");
    nodesAt(200);
    seen([], []);
    expect(await send()).toBe("second");
  });

  it("forgets one the server did not take, and sends nothing it could not write down", async () => {
    call.mockImplementationOnce((_contract, _method, _args, _signer, onStage, onSigned) => {
      onSigned?.(LAST_LEDGER);
      onStage("sending");
      return Promise.reject(new Error("too many"));
    });
    await expect(send()).rejects.toThrow("too many");
    expect(withdrawer.pendingSend(keys)).toBeNull();
    vi.spyOn(store, "setItem").mockImplementationOnce(() => {
      throw new Error("the browser is full");
    });
    const sent = vi.fn();
    await expect(withdrawer.send(keys, recipient, 5n, sent)).rejects.toThrow("the browser is full");
    expect(sent).not.toHaveBeenCalledWith("sending");
  });

  it("leaves aside one so old that the network no longer remembers it", async () => {
    answers = [{ status: "unknown" }];
    await expect(send()).rejects.toThrow("unconfirmed");
    vi.useFakeTimers({ now: Date.now() + 7 * 24 * 3600 * 1000, toFake: ["Date"] });
    expect(withdrawer.pendingSend(keys)).toBeNull();
    vi.useRealTimers();
  });
});
