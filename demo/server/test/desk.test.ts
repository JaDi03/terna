import { Keypair } from "@stellar/stellar-sdk";
import { auditorEncryptionSeed, closeSignature, encryptionKeyOf, testnet, type FullAudit, type RfqReader, type RfqView } from "@terna/client";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { sealCeiling } from "../../../packages/client/src/ceiling.ts";
import { sealRequest } from "../../../packages/client/src/request-document.ts";
import type { DemoSet } from "../src/companies.ts";
import { DemoDesk } from "../src/desk.ts";
import { newSet } from "./set.ts";

const viewKey = `0x${"5a".repeat(32)}`;
const keys = { viewKey, identity: Keypair.random() };
const document = { title: "Laptops", quantity: "10", specifications: "", delivery: "" };
/** A drand quicknet round of the past. */
const ROUND = 20_000_000n;
const LOWEST = { amount: 50_000_000n };

let set: DemoSet;
let stranger: string;
let auditorKey: string;
let drandSignature: string;
let rfqs: Map<number, RfqView>;
let ceiling: Awaited<ReturnType<typeof sealCeiling>> | null;
let desk: DemoDesk;

const signer = { rule: vi.fn(), anchor: vi.fn(), confirmStray: vi.fn() };
const audit = vi.fn();
const rfq = (id: number, fields: Partial<RfqView>): RfqView =>
  ({ id, buyer: set.buyer.id, invited: set.suppliers.map((one) => one.id), requestHash: "cc".repeat(32), hasCeiling: false, ...fields }) as RfqView;

beforeAll(async () => {
  set = await newSet();
  stranger = await encryptionKeyOf(crypto.getRandomValues(new Uint8Array(32)));
  auditorKey = await encryptionKeyOf(await auditorEncryptionSeed(viewKey));
  drandSignature = Buffer.from(await closeSignature(ROUND)).toString("hex");
});

beforeEach(() => {
  vi.resetAllMocks();
  ceiling = null;
  const [first = ""] = set.suppliers.map(({ id }) => id);
  const real = "ab".repeat(32);
  rfqs = new Map([
    [1, rfq(1, { buyer: real, invited: [real] })],
    [2, rfq(2, { buyer: real })],
    [3, rfq(3, { invited: [first, real] })],
    [4, rfq(4, { invited: [] })],
    [5, rfq(5, {})],
  ]);
  const reader = {
    network: testnet,
    count: () => Promise.resolve(rfqs.size),
    rfq: (id: number) => Promise.resolve(rfqs.get(id)),
    latest: () => Promise.resolve({ total: rfqs.size, rfqs: [...rfqs.values()] }),
    bids: () => Promise.resolve([]),
    ceiling: () => Promise.resolve(ceiling),
  };
  const nodes = [{ ...reader }];
  desk = new DemoDesk({ ...reader, nodes } as unknown as RfqReader, set, keys, signer, audit);
  audit.mockImplementation((_network, _reader, _key, id: number) => Promise.resolve({ rfq: rfqs.get(id), ceiling: null } as FullAudit));
});

it("reads and signs only RFQs between the demo's companies", async () => {
  const [supplier = ""] = set.suppliers.map(({ id }) => id);
  for (const id of [0, 1, 2, 3, 4, 6, -1]) {
    expect(await desk.audit(id)).toBeNull();
    expect(await desk.request(id, new Uint8Array(1))).toBeNull();
    expect(await desk.rule(id, supplier, true)).toBeNull();
    expect(await desk.anchor(id, { reportHash: "", recordHash: "" })).toBeNull();
    expect(await desk.confirmStray(id, supplier, { changeNote: 1n, amount: 1n })).toBeNull();
  }
  expect(audit).not.toHaveBeenCalled();
  for (const call of Object.values(signer)) expect(call).not.toHaveBeenCalled();
  expect((await desk.audit(5))?.rfq.id).toBe(5);
  expect((await desk.latest()).rfqs.map(({ id }) => id)).toEqual([5]);
});

it("opens the request of a demo RFQ", async () => {
  const readers = [await encryptionKeyOf(set.buyer.encryptionSeed), auditorKey];
  const { body, hash } = await sealRequest(document, readers);
  rfqs.set(5, rfq(5, { requestHash: hash }));
  expect(await desk.request(5, body)).toEqual(document);
  expect(await desk.request(5, Uint8Array.from([...body, 0]))).toBeNull();
});

it("does not open what someone else bought, even when a demo RFQ names it", async () => {
  const { body, hash } = await sealRequest(document, [stranger, auditorKey]);
  rfqs.set(5, rfq(5, { requestHash: hash }));
  expect(await desk.request(5, body)).toBeNull();
});

it("does not show someone else's maximum, even when a demo RFQ carries it", { timeout: 20_000 }, async () => {
  const own = crypto.getRandomValues(new Uint8Array(32));
  const seal = async (reader: string, seed: Uint8Array<ArrayBuffer>) =>
    sealCeiling(LOWEST.amount, [reader, auditorKey], testnet.rfqContract, "cc".repeat(32), ROUND, seed);
  rfqs.set(5, rfq(5, { hasCeiling: true, drandRound: ROUND, drandSignature }));
  audit.mockImplementation(() => Promise.resolve({ rfq: rfqs.get(5), ceiling: LOWEST }));
  ceiling = await seal(await encryptionKeyOf(own), own);
  expect(await desk.audit(5)).toBeNull();
  ceiling = await seal(await encryptionKeyOf(set.buyer.encryptionSeed), set.buyer.encryptionSeed);
  expect((await desk.audit(5))?.ceiling?.amount).toBe(LOWEST.amount);
});
