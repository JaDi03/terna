import { Account, Contract, Keypair, nativeToScVal, rpc, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContractCaller, outcomeOf } from "../src/contract-call.ts";
import { testnet } from "../src/network.ts";
import { TernaServer } from "../src/server.ts";

// The network and Terna's server are stand-ins; what is signed and compared is real
const signer = Keypair.random();
const nobody = StrKey.encodeEd25519PublicKey(Buffer.alloc(32));
const amount = (value: bigint) => [nativeToScVal(value, { type: "i128" })];

function transaction(contract: string, method: string, args: xdr.ScVal[]) {
  const built = new TransactionBuilder(new Account(nobody, "0"), { fee: "100", networkPassphrase: testnet.passphrase })
    .addOperation(new Contract(contract).call(method, ...args))
    .setTimeout(60)
    .build();
  const operation = built.operations[0];
  if (operation?.type !== "invokeHostFunction" || operation.func.type !== "hostFunctionTypeInvokeContract") throw new Error("not a call");
  const root = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(operation.func.invokeContract),
    subInvocations: [],
  });
  const credentials = xdr.SorobanCredentials.sorobanCredentialsAddress(
    new xdr.SorobanAddressCredentials({
      address: xdr.ScAddress.fromXdr(new Contract(contract).address().toScAddress().toXdr()),
      nonce: 1n,
      signatureExpirationLedger: 0,
      signature: xdr.ScVal.scvVoid(),
    }),
  );
  return { func: operation.func, envelope: built.toEnvelope(), entry: new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation: root }) };
}

const wanted = transaction(testnet.poolContract, "transact", amount(5n));
const other = transaction(testnet.rfqContract, "transfer", amount(5n));
const simulate = vi.spyOn(rpc.Server.prototype, "simulateTransaction");
const look = vi.spyOn(rpc.Server.prototype, "getTransaction");
const latest = vi.spyOn(rpc.Server.prototype, "getLatestLedger");
const relay = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const found = (status: string, latestLedger: number, envelopeXdr = wanted.envelope) =>
  ({ status, latestLedger, envelopeXdr }) as unknown as rpc.Api.GetTransactionResponse;
const asks = (entry: xdr.SorobanAuthorizationEntry) => {
  simulate.mockResolvedValue({ latestLedger: 100, result: { auth: [entry] } } as unknown as rpc.Api.SimulateTransactionResponse);
};
/** The next answer, from both nodes. */
const next = (answer: rpc.Api.GetTransactionResponse) => look.mockResolvedValueOnce(answer).mockResolvedValueOnce(answer);
const call = async () => {
  const result = new ContractCaller(testnet, new TernaServer(testnet)).call(testnet.poolContract, "transact", amount(5n), signer, () => undefined);
  const settled = result.catch((error: unknown) => error);
  await vi.runAllTimersAsync();
  return settled;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", relay);
  asks(wanted.entry);
  look.mockReset();
  latest.mockReset();
  relay.mockReset().mockImplementation(() => Promise.resolve(Response.json({ status: "sent", hash: "aa" })));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("tells a transaction whose call failed from one that went in or is still on its way", async () => {
  const caller = new ContractCaller(testnet, new TernaServer(testnet));
  const answers: boolean[] = [];
  for (const status of ["FAILED", "SUCCESS", "NOT_FOUND"]) {
    look.mockResolvedValueOnce(found(status, 101));
    answers.push(await caller.hasFailed("aa"));
  }
  expect(answers).toEqual([true, false, false]);
});

it("does not wait for ever for a node that never answers", () => {
  expect(new ContractCaller(testnet, new TernaServer(testnet)).rpc.httpClient.defaults.timeout).toBe(15_000);
});

describe("calling a contract", () => {
  it("signs only the call it was asked to make", async () => {
    asks(other.entry);
    expect(String(await call())).toContain("the network asked to sign another call");
    expect(relay).not.toHaveBeenCalled();
  });

  it("asks again when the network fails after sending, instead of failing", async () => {
    for (let node = 0; node < 3; node++) look.mockRejectedValueOnce(new TypeError("fetch failed"));
    next(found("NOT_FOUND", 101)).mockResolvedValue(found("SUCCESS", 102));
    expect(await call()).toEqual({ status: "confirmed", transaction: "aa" });
    expect(relay).toHaveBeenCalledTimes(1);
  });

  it("does not say no until the signature runs out", async () => {
    next(found("NOT_FOUND", 124));
    next(found("NOT_FOUND", 127)).mockResolvedValue(found("NOT_FOUND", 128));
    expect(await call()).toEqual({ status: "expired" });
    expect(look).toHaveBeenCalledTimes(6);
  });

  it.each(["SUCCESS", "FAILED", "NOT_FOUND"])("does not take the word of one node (%s) for how it ended", async (status) => {
    look.mockImplementation(() => Promise.resolve(look.mock.calls.length % 2 ? found(status, 999_999) : found("NOT_FOUND", 101)));
    expect(await call()).toEqual({ status: "unknown" });
  });

  it("does not take the number of a new RFQ from one node", async () => {
    vi.useRealTimers();
    const signed = { func: wanted.func, auth: [], validUntil: 124 };
    const gives = (id: bigint) => ({ ...found("SUCCESS", 101), returnValue: nativeToScVal(id, { type: "u64" }) }) as rpc.Api.GetTransactionResponse;
    look.mockResolvedValueOnce(gives(1n)).mockResolvedValueOnce(gives(9n)).mockResolvedValue(gives(1n));
    expect(await outcomeOf(testnet, signed, "aa")).toEqual({ status: "confirmed", value: 1n });
    expect(look).toHaveBeenCalledTimes(4);
  });

  it("does not take somebody else's transaction as its own", async () => {
    next(found("SUCCESS", 101, other.envelope)).mockResolvedValue(found("SUCCESS", 130, other.envelope));
    expect(await call()).toEqual({ status: "expired" });
  });

  it("says no when its own transaction failed", async () => {
    look.mockResolvedValue(found("FAILED", 101));
    expect(await call()).toEqual({ status: "refused", code: null });
  });

  it("gives up without an answer when the network never comes back", async () => {
    look.mockRejectedValue(new TypeError("fetch failed"));
    expect(await call()).toEqual({ status: "unknown" });
  });

  it("takes an unreadable answer of the server as unknown, not as a no", async () => {
    latest.mockResolvedValue({ sequence: 128 } as rpc.Api.GetLatestLedgerResponse);
    for (const body of ["{\"status\":", "null", "<html>"]) {
      relay.mockResolvedValueOnce(new Response(body));
      expect(await call()).toEqual({ status: "expired" });
    }
  });
});

it("does not go on with a request the server did not keep", async () => {
  relay.mockResolvedValue(new Response("not found", { status: 404 }));
  await expect(new TernaServer(testnet).saveRequest("aa", new Uint8Array(1))).rejects.toThrow("unavailable");
});
