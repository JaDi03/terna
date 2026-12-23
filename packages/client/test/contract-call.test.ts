import { Account, Contract, Keypair, nativeToScVal, rpc, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContractCaller } from "../src/contract-call.ts";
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
  return { envelope: built.toEnvelope(), entry: new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation: root }) };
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
    look.mockRejectedValueOnce(new TypeError("fetch failed")).mockResolvedValueOnce(found("NOT_FOUND", 101)).mockResolvedValue(found("SUCCESS", 102));
    expect(await call()).toEqual({ status: "confirmed", transaction: "aa" });
    expect(relay).toHaveBeenCalledTimes(1);
  });

  it("does not say no until the signature runs out", async () => {
    look.mockResolvedValueOnce(found("NOT_FOUND", 124)).mockResolvedValueOnce(found("NOT_FOUND", 125)).mockResolvedValue(found("NOT_FOUND", 126));
    expect(await call()).toEqual({ status: "expired" });
    expect(look).toHaveBeenCalledTimes(3);
  });

  it("does not take somebody else's transaction as its own", async () => {
    look.mockResolvedValueOnce(found("SUCCESS", 101, other.envelope)).mockResolvedValue(found("SUCCESS", 130, other.envelope));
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
    latest.mockResolvedValue({ sequence: 126 } as rpc.Api.GetLatestLedgerResponse);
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
