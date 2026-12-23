import { Keypair, scValToNative, xdr } from "@stellar/stellar-sdk";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AuditSigner, auditorKeysFromFile, type AuditorKeys } from "../src/audit-signer.ts";
import { rulingMessage } from "../src/audit.ts";
import { anchorMessage, type AuditFiles, type auditFromChain } from "../src/audit-report.ts";
import { auditorEncryptionSeed } from "../src/auditor-key.ts";
import { bidContext, sealBid } from "../src/bid-envelope.ts";
import { closeSignature } from "../src/drand.ts";
import { fromHex, toHex } from "../src/hex.ts";
import { auditMessage } from "../src/messages.ts";
import { testnet } from "../src/network.ts";
import { noteCommitment } from "../src/poseidon2.ts";
import type { BidView, RfqReader, RfqView } from "../src/rfq.ts";
import { encryptionKeyOf } from "../src/sealed-box.ts";
import { TernaServer } from "../src/server.ts";
import { strayMessage, type Stray } from "../src/stray.ts";

const identity = Keypair.random();
const viewKey = `0x${toHex(crypto.getRandomValues(new Uint8Array(32)))}`;
const [good, bad] = ["aa".repeat(32), "bb".repeat(32)] as const;
/** A drand quicknet round of the past. */
const ROUND = 20_000_000n;
const IN_TIME = new Date("2026-01-02T00:00:00Z");

let network: typeof testnet;
let rfq: RfqView;
let bids: BidView[];
let signer: AuditSigner;
let keys: AuditorKeys & { identity: Keypair };
let files: AuditFiles | null;
let last: Awaited<ReturnType<RfqReader["anchored"]>>;
const onChain: Stray[] = [{ changeNote: 5n, amount: 10n }];
/** What the second node says instead, when it does not agree. */
let other: { bids?: BidView[]; files?: AuditFiles; strays?: Stray[] };
const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
/** Every request the server got, as text. */
const bodies = () => request.mock.calls.map(([, init]) => (typeof init?.body === "string" ? init.body : ""));

// Envelopes are sealed with the real drand network; chain and server are stand-ins
beforeAll(async () => {
  const buyer = crypto.getRandomValues(new Uint8Array(32));
  const readers = await Promise.all([buyer, await auditorEncryptionSeed(viewKey)].map(encryptionKeyOf));
  const [buyerEncryptionKey = "", auditorEncryptionKey = ""] = readers;
  network = { ...testnet, auditorIdentity: toHex(identity.rawPublicKey()), auditorEncryptionKey };
  const secret = { price: 50_000_000n, noteKey: 1n, blinding: 2n, noteEncryptionKey: new Uint8Array(1216) };
  const deliver = async (supplier: string, price: bigint): Promise<BidView> => ({
    supplier,
    commitment: `0x${noteCommitment(price, 1n, 2n).toString(16)}`,
    envelope: await sealBid(secret, readers, bidContext(network.rfqContract, 3, supplier), ROUND, buyer),
    bond: "Invalid",
  });
  bids = await Promise.all([deliver(good, secret.price), deliver(bad, 60_000_000n)]);
  const drandSignature = toHex(await closeSignature(ROUND));
  rfq = { id: 3, phase: "paid", closesAt: new Date("2026-01-01T00:00:00Z"), drandRound: ROUND, drandSignature, buyerEncryptionKey, bond: 10_000_000n } as RfqView;
  const second = { ...network, rpcUrl: "https://second-node.test" };
  const witness = { network: second, rfq: () => Promise.resolve(rfq), bids: () => Promise.resolve(other.bids ?? bids) };
  const reader = {
    rfq: () => Promise.resolve(rfq),
    bids: () => Promise.resolve(bids),
    anchored: () => Promise.resolve(last),
    nodes: [{ network, rfq: () => Promise.resolve(rfq), bids: () => Promise.resolve(bids) }, witness],
  } as unknown as RfqReader;
  const audit = ((from: typeof testnet) => Promise.resolve({ files: from === second ? (other.files ?? files) : files })) as unknown as typeof auditFromChain;
  const strays = (from: typeof testnet) => Promise.resolve(from === second ? (other.strays ?? onChain) : onChain);
  signer = new AuditSigner(network, reader, new TernaServer(network), audit, strays);
  keys = { viewKey, identity };
});
beforeEach(() => {
  files = { report: "", record: "", reportHash: "11".repeat(32), recordHash: "22".repeat(32) };
  last = null;
  other = {};
  request.mockReset().mockImplementation(() => Promise.resolve(Response.json({ status: "sent", hash: "00" })));
  vi.stubGlobal("fetch", request);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** The call the server was asked to send, once its own signature checks out. */
function sentCall() {
  const { func, signature } = JSON.parse(bodies().at(-1) ?? "") as { func: string; signature: string };
  expect(identity.verify(auditMessage(network.rfqContract, func), fromHex(signature))).toBe(true);
  const call = xdr.HostFunction.fromXdr(func, "base64");
  if (call.type !== "hostFunctionTypeInvokeContract") throw new Error("not a call");
  const { functionName, args } = call.invokeContract;
  return [new TextDecoder().decode(functionName.bytes), ...args.map((arg) => scValToNative(arg) as unknown)];
}

describe("the auditor's own signature", () => {
  it.each([
    [good, false],
    [bad, true],
  ])("rules what the envelope says (%s)", async (supplier, upheld) => {
    expect(await signer.rule(keys, 3, supplier, upheld, IN_TIME)).toEqual({ status: "sent", hash: "00" });
    const [method, id, about, answer, signature] = sentCall();
    expect([method, id, toHex(about as Uint8Array), answer]).toEqual(["rule_mark", 3n, supplier, upheld]);
    expect(identity.verify(rulingMessage(network.rfqContract, 3, supplier, upheld), signature as Uint8Array)).toBe(true);
  });

  it("is not given to the opposite, to no mark, or once the time to rule is over", async () => {
    expect(await signer.rule(keys, 3, good, true, IN_TIME)).toEqual({ status: "mismatch" });
    expect(await signer.rule(keys, 3, bad, false, IN_TIME)).toEqual({ status: "mismatch" });
    expect(await signer.rule(keys, 3, "cc".repeat(32), true, IN_TIME)).toEqual({ status: "not-waiting" });
    expect(await signer.rule(keys, 3, bad, true, new Date("2026-01-15T00:00:00Z"))).toEqual({ status: "not-waiting" });
    expect(request).not.toHaveBeenCalled();
  });

  it("anchors the files the person saw, with the next number", async () => {
    last = { seq: 4, reportHash: "33".repeat(32), recordHash: "22".repeat(32) };
    if (!files) throw new Error("no files");
    expect((await signer.anchor(keys, 3, files)).status).toBe("sent");
    const [method, , , , signature] = sentCall();
    expect(method).toBe("anchor");
    expect(identity.verify(anchorMessage(network.rfqContract, 3, 5, files), signature as Uint8Array)).toBe(true);
  });

  it("does not anchor files that changed, the same ones twice, or an audit that is not final", async () => {
    const seen = { reportHash: "11".repeat(32), recordHash: "22".repeat(32) };
    expect(await signer.anchor(keys, 3, { ...seen, recordHash: "33".repeat(32) })).toEqual({ status: "mismatch" });
    last = { seq: 1, ...seen };
    expect(await signer.anchor(keys, 3, seen)).toEqual({ status: "not-waiting" });
    files = null;
    last = null;
    expect(await signer.anchor(keys, 3, seen)).toEqual({ status: "not-waiting" });
    expect(request).not.toHaveBeenCalled();
  });

  it("is not given to what only one node says", async () => {
    const [first, ...rest] = bids;
    if (!first || !files) throw new Error("no bids");
    const damaged = { ...first, envelope: first.envelope.slice(0, -1) };
    other = { bids: [damaged, ...rest], files: { ...files, recordHash: "33".repeat(32) }, strays: [] };
    await expect(signer.rule(keys, 3, good, false, IN_TIME)).rejects.toThrow("second node");
    await expect(signer.anchor(keys, 3, files)).rejects.toThrow("second node");
    await expect(signer.confirmStray(keys, 3, good, { changeNote: 5n, amount: 10n })).rejects.toThrow("second node");
    expect(request).not.toHaveBeenCalled();
  });

  it("never sends a key to the server", async () => {
    await signer.rule(keys, 3, bad, true, IN_TIME);
    await signer.anchor(keys, 3, { reportHash: "11".repeat(32), recordHash: "22".repeat(32) });
    expect(await signer.confirmStray(keys, 3, good, { changeNote: 5n, amount: 10n })).toBe(true);
    const all = bodies().join();
    expect(request).toHaveBeenCalledTimes(3);
    for (const wrong of [{ changeNote: 6n, amount: 10n }, { changeNote: 5n, amount: 11n }]) {
      expect(await signer.confirmStray(keys, 3, good, wrong)).toBe(false);
    }
    expect(request).toHaveBeenCalledTimes(3);
    for (const key of [identity.secret(), viewKey.slice(2), toHex(identity.rawSecretKey())]) expect(all).not.toContain(key);
  });
});

it("gives a supplier only the stray deposits the auditor really signed", async () => {
  const signed = (by: Keypair, changeNote: bigint) => ({
    changeNote: changeNote.toString(),
    amount: "10",
    signature: toHex(by.sign(strayMessage(network.rfqContract, good, { changeNote, amount: 10n }))),
  });
  request.mockResolvedValue(Response.json({ strays: [signed(identity, 5n), signed(Keypair.random(), 6n)] }));
  expect((await new TernaServer(network).signedStrays(good)).map(({ changeNote }) => changeNote)).toEqual([5n]);
});

describe("the auditor file", () => {
  const read = (file: unknown) => auditorKeysFromFile(network, typeof file === "string" ? file : JSON.stringify(file));

  it("opens with both keys, or reads only without the signing one", async () => {
    expect((await read({ viewKey, signingKey: identity.secret() })).identity?.publicKey()).toBe(identity.publicKey());
    expect(await read({ viewKey })).toEqual({ viewKey, identity: null });
  });

  it("is refused when it is not this contract's, and the error never repeats a key", async () => {
    const other = Keypair.random().secret();
    const cases: [unknown, string][] = [
      ["not json", "unreadable"],
      ["null", "unreadable"],
      [{}, "unreadable"],
      [{ viewKey, signingKey: "not a key" }, "unreadable"],
      [{ viewKey: `0x${"0b".repeat(32)}`, signingKey: identity.secret() }, "other-pool"],
      [{ viewKey, signingKey: other }, "other-auditor"],
    ];
    for (const [file, problem] of cases) {
      const error = await read(file).then(() => null, String);
      expect(error).toContain(problem);
      expect(error).not.toContain(other);
    }
  });
});
