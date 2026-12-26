import { rpc } from "@stellar/stellar-sdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as contractCall from "../src/contract-call.ts";
import { RfqCreator } from "../src/create-rfq.ts";
import { fromHex } from "../src/hex.ts";
import { companyId, deriveCompanyKeys } from "../src/keys.ts";
import { testnet } from "../src/network.ts";
import type { RfqReader } from "../src/rfq.ts";
import type { SupplierContact, TernaServer } from "../src/server.ts";

// Chain and server are stand-ins: `rfqs` is what the contract holds
const options = vi.hoisted((): unknown[] => []);
const calls = vi.hoisted((): { ceiling?: { commitment: bigint; envelope: Uint8Array } }[] => []);
const chain = vi.hoisted(() => ({ rfqs: [] as { request_hash: Uint8Array; buyer_identity: Uint8Array }[], down: false }));
vi.mock("../src/generated/terna-rfq.ts", () => ({
  Client: class {
    constructor(given: unknown) {
      options.push(given);
    }
    get_rfq_count = () => (chain.down ? Promise.reject(new TypeError("fetch failed")) : Promise.resolve({ result: BigInt(chain.rfqs.length) }));
    get_rfq = ({ rfq_id }: { rfq_id: bigint }) => Promise.resolve({ result: { unwrap: () => chain.rfqs[Number(rfq_id) - 1] } });
    create_rfq = (args: { ceiling?: { commitment: bigint; envelope: Uint8Array } }) =>
      Promise.resolve(void calls.push(args)).then(() => ({
        result: { isErr: () => false },
        built: { operations: [{ type: "invokeHostFunction", func: { toXdr: () => "" } }] },
        simulationData: { result: { auth: [] } },
      }));
  },
}));
const outcome = vi.spyOn(contractCall, "outcomeOf");
vi.spyOn(contractCall, "signCall").mockImplementation((func) => Promise.resolve({ func, auth: [], validUntil: 0 }));
vi.spyOn(rpc.Server.prototype, "getLatestLedger").mockResolvedValue({ sequence: 1 } as rpc.Api.GetLatestLedgerResponse);

const buyer = await deriveCompanyKeys(new Uint8Array(32).fill(5));
const stranger = await deriveCompanyKeys(new Uint8Array(32).fill(6));
const document = { title: "Paper", quantity: "10", specifications: "A4", delivery: "Monday" };
const asked = () => ({ document, suppliers: [], closesAt: new Date(), bond: 10_000_000n, ceiling: null as bigint | null });
const relay = vi.fn(() => Promise.resolve({ status: "sent", hash: "aa" }));
let hashes: string[];
let creator: RfqCreator;
const approved = new Map([["01", "Acme"]]);
const witness = { supplierNames: () => Promise.resolve(approved) } as unknown as RfqReader;
const create = () => creator.create(buyer, asked(), () => undefined);
const land = (hash = "", keys = buyer) => chain.rfqs.push({ request_hash: fromHex(hash), buyer_identity: fromHex(companyId(keys)) });

beforeEach(() => {
  chain.rfqs = [];
  chain.down = false;
  hashes = [];
  relay.mockClear();
  outcome.mockReset();
  const saveRequest = (hash: string) => Promise.resolve(void hashes.push(hash));
  creator = new RfqCreator(testnet, { saveRequest, openAccount: () => Promise.resolve(), relay } as unknown as TernaServer, { nodes: [witness, witness] } as unknown as RfqReader);
});
afterEach(() => {
  expect(hashes.length).toBe(relay.mock.calls.length);
});

it("finds an RFQ whose confirmation got lost, instead of creating another", async () => {
  outcome.mockResolvedValue({ status: "unknown" });
  chain.down = true;
  await expect(create()).rejects.toThrow("unconfirmed");
  await expect(create()).rejects.toThrow("unconfirmed");
  chain.down = false;
  land(hashes[0]);
  expect(await create()).toEqual({ id: 1, transaction: null });
  expect(relay).toHaveBeenCalledTimes(1);
});

it("sends again once the first one is known not to be there", async () => {
  outcome.mockResolvedValueOnce({ status: "unknown" }).mockResolvedValue({ status: "confirmed", value: 1n });
  await expect(create()).rejects.toThrow("unconfirmed");
  expect(await create()).toEqual({ id: 1, transaction: "aa" });
  expect(relay).toHaveBeenCalledTimes(2);
});

it("does not take the RFQ of somebody who copied the request hash", async () => {
  outcome.mockImplementation(() => {
    land(hashes[0]);
    land(hashes[0], stranger);
    return Promise.resolve({ status: "expired" });
  });
  expect((await create()).id).toBe(1);
});

it("says it was refused when its signature ran out and the chain does not have it", async () => {
  outcome.mockResolvedValue({ status: "expired" });
  await expect(create()).rejects.toThrow("refused");
});

it("invites nobody under a name a second node does not give", async () => {
  const supplier: SupplierContact = { identity: "01", name: "Acme Ltd", encryptionKey: "00" };
  await expect(creator.create(buyer, { ...asked(), suppliers: [supplier] }, () => undefined)).rejects.toThrow("second node");
  expect(hashes).toEqual([]);
});

it("does not wait for ever for a node that never answers", () => {
  expect(options.at(-1)).toHaveProperty("server.httpClient.defaults.timeout", 15_000);
});

it("seals the maximum for the contract, and leaves it out when there is none", async () => {
  outcome.mockResolvedValue({ status: "confirmed", value: 1n });
  await create();
  expect(calls.at(-1)?.ceiling).toBeUndefined();
  await creator.create(buyer, { ...asked(), ceiling: 50_000_000n }, () => undefined);
  const sealed = calls.at(-1)?.ceiling;
  expect(sealed?.commitment).toBeGreaterThan(0n);
  expect(sealed?.envelope.length).toBeGreaterThan(100);
});
