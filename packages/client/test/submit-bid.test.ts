import { scValToNative, type Keypair, type xdr } from "@stellar/stellar-sdk";
import { mainnetClient, roundAt } from "tlock-js";
import { expect, it, vi } from "vitest";
import type { CallResult, ContractCaller } from "../src/contract-call.ts";
import { fromHex } from "../src/hex.ts";
import { companyId, deriveCompanyKeys } from "../src/keys.ts";
import { testnet } from "../src/network.ts";
import type { PoolWallet } from "../src/private-pool.ts";
import { encryptionKeyOf } from "../src/sealed-box.ts";
import type { TernaServer } from "../src/server.ts";
import { BidSubmitter } from "../src/submit-bid.ts";

const chain = vi.hoisted(() => ({ rfq: {} }));
vi.mock("../src/generated/terna-rfq.ts", () => ({
  Client: class {
    get_rfq = () => Promise.resolve({ result: { unwrap: () => chain.rfq } });
    get_bids = () => Promise.resolve({ result: { unwrap: () => [] } });
  },
}));

// The envelope is sealed with the real drand network; chain, pool and server are stand-ins
it("joins small notes from the supplier's account of this RFQ, once Terna keeps its reserve", async () => {
  const supplier = await deriveCompanyKeys(new Uint8Array(32).fill(3));
  const closesAt = Date.now() + 10 * 60_000;
  const own = fromHex(await encryptionKeyOf(supplier.encryptionSeed));
  chain.rfq = {
    status: { tag: "Open" },
    close_ts: BigInt(Math.floor(closesAt / 1000)),
    close_round: BigInt(roundAt(closesAt, await mainnetClient().chain().info())),
    invited: [fromHex(companyId(supplier))],
    buyer_enc_pk: own,
    bond: 10_000_000n,
  };
  // Any XDR value: the stand-in contracts do not read the proof
  const proof = { proof: "AAAAAQ==", extData: "AAAAAQ==" };
  const join = { ...proof, spent: () => Promise.resolve(true) };
  const wallet = {
    noteKey: 1001n,
    noteEncryptionKey: new Uint8Array(1216).fill(7),
    proveJoin: vi.fn<PoolWallet["proveJoin"]>().mockResolvedValueOnce(join).mockResolvedValue(null),
    proveSpend: () => Promise.resolve(proof),
  } as unknown as PoolWallet;
  const steps: string[] = [];
  const signers: string[] = [];
  const call = (_contract: string, method: string, args: xdr.ScVal[], signer: Keypair): Promise<CallResult> => {
    steps.push(method);
    signers.push(signer.publicKey());
    if (method === "transact" && args[2]) signers.push(String(scValToNative(args[2])));
    return Promise.resolve({ status: "confirmed", transaction: "tx" });
  };
  const openAccount = () => {
    steps.push("openAccount");
    return Promise.resolve();
  };
  const submitter = new BidSubmitter(
    testnet,
    { openAccount } as unknown as TernaServer,
    { call } as unknown as ContractCaller,
  );

  for (const price of [0n, testnet.minAmount - 1n, testnet.maxAmount + 1n]) {
    await expect(submitter.submit(supplier, wallet, 9, price, () => undefined)).rejects.toThrow("bad-price");
  }
  const badKey: PoolWallet = { ...wallet, noteEncryptionKey: new Uint8Array(32) };
  await expect(submitter.submit(supplier, badKey, 9, 50_000_000n, () => undefined)).rejects.toThrow("cannot encrypt");
  expect(steps).toEqual([]);

  expect(await submitter.submit(supplier, wallet, 9, 50_000_000n, () => undefined)).toBe("tx");
  expect(steps).toEqual(["openAccount", "transact", "submit_bid"]);
  expect(new Set(signers)).toEqual(new Set([(await supplier.throwawayAccount("bid", "9")).publicKey()]));
});
