import { readFileSync } from "node:fs";
import { Account, Contract, nativeToScVal, rpc, scValToNative, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { defaultChainInfo, roundAt } from "tlock-js";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import example from "../../../deployments/testnet/example.json" with { type: "json" };
import { awardInputs, proofArg, type AwardInputs } from "../src/award.ts";
import { acceptsProof, PUBLIC_INPUTS } from "../src/award-verifier.ts";
import { bidContext, sealBid } from "../src/bid-envelope.ts";
import { closeSignature } from "../src/drand.ts";
import { fromHex, toHex } from "../src/hex.ts";
import { companyId, deriveCompanyKeys, type CompanyKeys } from "../src/keys.ts";
import { testnet } from "../src/network.ts";
import { WitnessError } from "../src/nodes.ts";
import { noteCommitment } from "../src/poseidon2.ts";
import { checkReceipt, makeReceipt, receiptFile, receiptMessage } from "../src/receipt.ts";
import { RfqReader, type BidView, type RfqView } from "../src/rfq.ts";
import { connect } from "../src/rpc-server.ts";
import { encryptionKeyOf } from "../src/sealed-box.ts";

const ID = 9;
const secret = { price: 79_000_000_000n, noteKey: 1001n, blinding: 2002n, noteEncryptionKey: new Uint8Array(1216).fill(7) };
const proof = new Uint8Array(256).fill(5);

// The envelope is sealed with the real drand network; the chain, the prover and the verifier are stand-ins
describe("a payment receipt", () => {
  let buyer: CompanyKeys;
  let winner: CompanyKeys;
  let rfq: RfqView;
  let bid: BidView;
  let text: string;
  const prove = vi.fn<(inputs: AwardInputs) => Promise<Uint8Array<ArrayBuffer>>>();
  /** Accepts the one proof, for the real quote and its real amount. */
  const accepts = vi.fn<typeof acceptsProof>();

  const node = (said: Partial<RfqView> = {}, rpcUrl = "one") =>
    ({
      network: { ...testnet, rpcUrl },
      count: () => Promise.resolve(ID),
      // The same company won an earlier one too
      rfq: (id: number) => (id <= ID ? Promise.resolve({ ...rfq, id, ...said }) : Promise.reject(new Error("RfqNotFound"))),
      bids: () => Promise.resolve([bid]),
    }) as unknown as RfqReader;
  const nodes = (...said: Partial<RfqView>[]) => ({ nodes: (said.length > 0 ? said : [{}, {}]).map((one, i) => node(one, String(i))) });
  const bytes = (content: string) => new TextEncoder().encode(content);
  const check = (content = text, reader = nodes()) => checkReceipt(testnet, reader, bytes(content), accepts);
  const make = (keys = winner, reader = nodes()) => makeReceipt(testnet, reader, keys, ID, prove, () => undefined, accepts);
  const change = (fields: Record<string, unknown>) => JSON.stringify({ ...(JSON.parse(text) as object), ...fields }, null, 2);
  /** A receipt with these terms, signed by whoever `keys` says. */
  const signed = async (keys: CompanyKeys, fields: { rfq?: number; units?: bigint; amount?: string }) => {
    const { rfq: id = ID, units = secret.price, amount = "7,900.00" } = fields;
    const signature = toHex(keys.identity.sign(await receiptMessage(testnet.rfqContract, { rfq: id, amount: units, proof })));
    return change({ rfq: id, amount, signature });
  };

  beforeAll(async () => {
    [buyer, winner] = (await Promise.all([1, 2].map((n) => deriveCompanyKeys(new Uint8Array(32).fill(n))))) as [CompanyKeys, CompanyKeys];
    const round = BigInt(roundAt(Date.now() - 60_000, defaultChainInfo));
    const supplier = companyId(winner);
    const [buyerKey, winnerKey] = (await Promise.all([buyer, winner].map((keys) => encryptionKeyOf(keys.encryptionSeed)))) as [string, string];
    const envelope = await sealBid(secret, [buyerKey, testnet.auditorEncryptionKey, winnerKey], bidContext(testnet.rfqContract, ID, supplier), round, winner.encryptionSeed);
    bid = { supplier, envelope, bond: "Refunded", commitment: `0x${noteCommitment(secret.price, secret.noteKey, secret.blinding).toString(16)}` };
    rfq = {
      id: ID,
      phase: "paid",
      closesAt: new Date(0),
      drandRound: round,
      drandSignature: toHex(await closeSignature(round)),
      bond: 10_000_000n,
      hasCeiling: false,
      buyer: companyId(buyer),
      buyerEncryptionKey: buyerKey,
      invited: [supplier],
      winner: supplier,
      requestHash: "ab".repeat(32),
      bidCount: 1,
    };
  });

  beforeEach(async () => {
    prove.mockReset().mockResolvedValue(proof);
    accepts.mockReset().mockImplementation(
      (given, inputs) =>
        given.join() === proof.join() &&
        BigInt(inputs.cPay?.[0] ?? 0) === BigInt(bid.commitment) &&
        inputs.minAmount?.[0] === secret.price.toString() &&
        inputs.maxAmount?.[0] === secret.price.toString(),
    );
    text = await make();
    accepts.mockClear();
  });

  it("proves exactly what the winner was paid, from its sealed quote and its keys alone", async () => {
    expect(await check()).toEqual({ state: "authentic", rfq: ID, supplier: companyId(winner), amount: secret.price });
    expect(JSON.parse(text)).toMatchObject({ rfq: ID, amount: "7,900.00", currency: "USDC", supplier: companyId(winner) });
    expect(receiptFile(ID)).toBe("terna-rfq-9-receipt.json");
    const [inputs] = prove.mock.calls[0] ?? [];
    expect(inputs).toMatchObject({ winner: ["0"], mode: ["0"], hasCeiling: ["0"], minAmount: ["79000000000"], maxAmount: ["79000000000"] });
    expect(inputs?.valid).toEqual(["1", ...Array<string>(9).fill("0")]);
  });

  it("holds neither the winner's key in the pool nor the blinding of its quote", () => {
    expect(Object.keys(JSON.parse(text) as object)).toEqual(["format", "network", "contract", "rfq", "supplier", "amount", "currency", "proof", "signature"]);
    for (const hidden of [secret.noteKey, secret.blinding]) {
      expect(text).not.toContain(hidden.toString(16).padStart(64, "0"));
      expect(text).not.toMatch(new RegExp(`"${hidden.toString()}"`));
    }
  });

  it("does not verify with a digit changed, whichever it is", async () => {
    const { proof: points, signature } = JSON.parse(text) as { proof: string; signature: string };
    const flip = (hex: string) => (hex.startsWith("0") ? "1" : "0") + hex.slice(1);
    const changes = [
      { amount: "7,901.00" },
      { amount: "7,900.0000001" },
      { proof: flip(points) },
      { signature: flip(signature) },
      { rfq: 8 },
      { rfq: 10 },
      { supplier: companyId(buyer) },
      { supplier: "ee".repeat(32) },
    ];
    for (const one of changes) expect(await check(change(one)), JSON.stringify(one)).toMatchObject({ state: "invalid" });
  });

  it("takes only an amount above zero that fits, written as Terna writes it", async () => {
    const amounts: [string, bigint][] = [
      ["0.00", 0n],
      ["7900.00", secret.price],
      ["7,900", secret.price],
      ["7,900.0", secret.price],
      ["7,900.000", secret.price],
      ["07,900.00", secret.price],
      ["79,00.00", secret.price],
      [" 7,900.00", secret.price],
      ["+7,900.00", secret.price],
    ];
    // Signed by the winner and with a verifier that says yes: only the way it is written is wrong
    accepts.mockReturnValue(true);
    for (const [amount, units] of amounts) expect(await check(await signed(winner, { amount, units })), amount).toEqual({ state: "invalid", rfq: null });
    for (const amount of ["-7,900.00", "7.9e3", "1,844,674,407,370.9551616", "٧٩٠٠", "", 7900, null]) {
      expect(await check(change({ amount })), String(amount)).toEqual({ state: "invalid", rfq: null });
    }
    expect(accepts).not.toHaveBeenCalled();
    expect(await check(await signed(winner, {}))).toMatchObject({ state: "authentic" });
  });

  it("carries nothing that its signature does not cover", async () => {
    const twice = text.replace('"amount"', '"amount": "9,999.00",\n  "amount"');
    for (const content of [twice, change({ note: "paid twice" }), change({ currency: "EUR" }), change({ currency: "US DC" }), text.replace("7,900", "7,\\u0039\\u0030\\u0030")]) {
      expect(await check(content), content).toEqual({ state: "invalid", rfq: null });
    }
    // Another way to end a line is still the same receipt
    expect(await check(text.replaceAll("\n", "\r\n"))).toMatchObject({ state: "authentic" });
  });

  it("does not verify when somebody else who knows the price makes it", async () => {
    accepts.mockReturnValue(true);
    expect(await check(await signed(buyer, {}))).toEqual({ state: "invalid", rfq: ID });
  });

  it("does not verify when a supplier that lost makes one of its own quote", async () => {
    accepts.mockReturnValue(true);
    const loser = companyId(buyer);
    const both = (winnerId: string) => ({
      nodes: nodes().nodes.map((one) =>
        Object.assign(one, {
          rfq: () => Promise.resolve({ ...rfq, winner: winnerId, bidCount: 2 }),
          bids: () => Promise.resolve([bid, { ...bid, supplier: loser, commitment: "0x5" }]),
        }),
      ),
    });
    const own = JSON.stringify({ ...(JSON.parse(await signed(buyer, {})) as object), supplier: loser }, null, 2);
    expect(await check(own, both(companyId(winner)))).toEqual({ state: "invalid", rfq: ID });
    // Only not having won it stops that file
    expect(await check(own, both(loser))).toMatchObject({ state: "authentic", supplier: loser });
  });

  it("does not verify against another quote, even signed", async () => {
    expect(await check(await signed(winner, { units: 1_000_000_000n, amount: "100.00" }))).toEqual({ state: "invalid", rfq: ID });
  });

  it("asks the nodes about the RFQ alone, never with the amount or the proof", async () => {
    const asked: unknown[][] = [];
    const watch = (one: RfqReader) =>
      new Proxy(one, {
        get: (target, name) => {
          const value: unknown = Reflect.get(target, name);
          return typeof value === "function" ? (...args: unknown[]) => (asked.push([name, ...args]), (value as (...args: unknown[]) => unknown)(...args)) : value;
        },
      });
    const reader = { nodes: nodes().nodes.map(watch) };
    await make(winner, reader);
    await check(text, reader);
    expect(asked.length).toBeGreaterThan(0);
    for (const [, ...args] of asked) expect(args).toEqual([ID]);
  });

  it("looks at the contract and the network before it asks anyone", async () => {
    const silent = { nodes: [] };
    for (const one of [{ contract: testnet.poolContract }, { network: "Public Global Stellar Network ; September 2015" }]) {
      expect(await check(change(one), silent)).toEqual({ state: "other-contract" });
    }
    for (const rfqId of ["9", 0, -1, 1.5, 1e300, null]) expect(await check(change({ rfq: rfqId }), silent)).toEqual({ state: "invalid", rfq: null });
  });

  it("says when the RFQ is not paid, and never makes one for it", async () => {
    for (const phase of ["open", "closed", "awarded", "void", "cancelled"] as const) {
      const reader = nodes({ phase }, { phase });
      expect(await check(text, reader)).toEqual({ state: "unpaid", rfq: ID });
      await expect(make(winner, reader)).rejects.toThrow("not-paid");
    }
    await expect(make(buyer)).rejects.toThrow("not-paid");
  });

  it("gives no answer when two nodes do not say the same, or one is missing", async () => {
    await expect(check(text, nodes({}, { phase: "awarded" }))).rejects.toThrow(WitnessError);
    await expect(check(text, nodes({}, { winner: companyId(buyer) }))).rejects.toThrow(WitnessError);
    await expect(check(text, nodes({}))).rejects.toThrow(WitnessError);
  });

  it("never calls a receipt false because the network failed", async () => {
    const down = () => Promise.reject(new Error("down"));
    const dead = { network: testnet, rfq: down, bids: down, count: down } as unknown as RfqReader;
    await expect(check(text, { nodes: [dead, dead] })).rejects.toThrow("down");
  });

  it("is not given to the winner when the verifier refuses its proof", async () => {
    accepts.mockReturnValue(false);
    await expect(make()).rejects.toThrow("rejected");
  });
});

/** The deployed verifier's own answer, asked to a node in a simulation. */
async function onStellar(proof: Uint8Array<ArrayBuffer>, inputs: AwardInputs): Promise<boolean> {
  const values = PUBLIC_INPUTS.flatMap((name) => inputs[name] ?? []).map((value) => nativeToScVal(BigInt(value), { type: "u256" }));
  const nobody = new Account(StrKey.encodeEd25519PublicKey(Buffer.alloc(32)), "0");
  const transaction = new TransactionBuilder(nobody, { fee: "100", networkPassphrase: testnet.passphrase })
    .addOperation(new Contract(testnet.awardVerifier).call("verify", proofArg(proof), xdr.ScVal.scvVec(values)))
    .setTimeout(60)
    .build();
  const simulation = await connect(testnet).simulateTransaction(transaction);
  if (!rpc.Api.isSimulationError(simulation)) return simulation.result !== undefined && scValToNative(simulation.result.retval) === true;
  if (/Error\((?:Contract, #0|Crypto, InvalidInput)\)/.test(simulation.error)) return false;
  throw new Error(simulation.error);
}

// Against Testnet, with the file the app serves
describe("the sample receipt", () => {
  const file = Uint8Array.from(readFileSync(new URL(`../../../apps/web/public/records/${receiptFile(example.receipt)}`, import.meta.url)));
  const { proof: hex, supplier } = JSON.parse(new TextDecoder().decode(file)) as { proof: string; supplier: string };
  const reader = new RfqReader(testnet);
  const inputsOf = (amount: bigint, commitment: bigint) =>
    awardInputs({ minAmount: amount, maxAmount: amount }, [supplier], [{ supplier, commitment, standing: "valid", secret: null }], supplier);

  it("verifies, and not with another amount", async () => {
    const [good, bad] = await Promise.all([
      checkReceipt(testnet, reader, file),
      checkReceipt(testnet, reader, new TextEncoder().encode(new TextDecoder().decode(file).replace('"3.00"', '"3.01"'))),
    ]);
    expect(good).toMatchObject({ state: "authentic", rfq: example.receipt, amount: 30_000_000n });
    expect(bad).toEqual({ state: "invalid", rfq: example.receipt });
  });

  it("gets the same answer on this device as from the deployed verifier", async () => {
    const quote = BigInt((await reader.bids(example.receipt)).find((one) => one.supplier === supplier)?.commitment ?? 0);
    const good = fromHex(hex);
    const flipped = (at: number) => good.map((byte, i) => (i === at ? byte ^ 1 : byte));
    // The same number of the field, written another way: the first of b plus the order
    const order = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;
    const above = (BigInt(`0x${hex.slice(128, 192)}`) + order).toString(16).padStart(64, "0");
    const rewritten = fromHex(hex.slice(0, 128) + above + hex.slice(192));
    const otherPoint = Uint8Array.from([...good.subarray(0, 192), ...good.subarray(0, 64)]);
    const cases: [Uint8Array<ArrayBuffer>, AwardInputs, boolean][] = [
      [good, inputsOf(30_000_000n, quote), true],
      [good, inputsOf(30_000_001n, quote), false],
      [good, inputsOf(30_000_000n, quote + 1n), false],
      [otherPoint, inputsOf(30_000_000n, quote), false],
      [rewritten, inputsOf(30_000_000n, quote), false],
      // Not on the curve: in a, in b and in c
      ...[10, 100, 200].map((at): [Uint8Array<ArrayBuffer>, AwardInputs, boolean] => [flipped(at), inputsOf(30_000_000n, quote), false]),
    ];
    const expected = cases.map(([, , answer]) => answer);
    expect(cases.map(([proof, inputs]) => acceptsProof(proof, inputs))).toEqual(expected);
    expect(await Promise.all(cases.map(([proof, inputs]) => onStellar(proof, inputs)))).toEqual(expected);
  });

  it("does not take an empty proof, one of another length or numbers out of the field", () => {
    const inputs = inputsOf(30_000_000n, 1n);
    expect(acceptsProof(new Uint8Array(256), inputs)).toBe(false);
    expect(acceptsProof(new Uint8Array(257), inputs)).toBe(false);
    expect(acceptsProof(fromHex(hex), inputsOf(30_000_000n, 2n ** 256n - 1n))).toBe(false);
    expect(() => acceptsProof(fromHex(hex), { cPay: ["1"] })).toThrow("award circuit");
  });
});
