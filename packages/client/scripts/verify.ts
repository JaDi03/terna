// Checks what this repository says about Terna against Stellar itself. It only reads: no key, no account, no .env.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { scValToNative, xdr } from "@stellar/stellar-sdk";
import example from "../../../deployments/testnet/example.json" with { type: "json" };
import deployment from "../../../deployments/testnet/rfq.json" with { type: "json" };
import { checkRecord } from "../src/check-record.ts";
import { Client } from "../src/generated/terna-rfq.ts";
import { testnet } from "../src/network.ts";
import { RfqReader } from "../src/rfq.ts";
import { connect } from "../src/rpc-server.ts";

const HORIZON = "https://horizon-testnet.stellar.org";
const RECORD = new URL(`../../../apps/web/public/records/terna-rfq-${String(example.rfq)}-record.json`, import.meta.url);
const ANSWER_MS = 20_000;

/** What each step of a purchase calls on the contract. */
const CALLS: Record<string, string> = {
  created: "create_rfq",
  quoted: "submit_bid",
  opened: "close",
  awarded: "award",
  paid: "pay",
  refunded: "refund_bond",
  signed: "anchor",
};

class Mismatch extends Error {}
const expect = (true_: boolean, otherwise: string): void => {
  if (!true_) throw new Mismatch(otherwise);
};

const server = connect(testnet);
const reader = new RfqReader(testnet);

async function hasCode(contract: string, expected: string): Promise<void> {
  const wasm = await server.getContractWasmByContractId(contract);
  const hash = createHash("sha256").update(wasm).digest("hex");
  expect(hash === expected, `the code on Stellar is ${hash}, not ${expected}`);
}

async function hasConfig(): Promise<void> {
  const client = new Client({ contractId: testnet.rfqContract, networkPassphrase: testnet.passphrase, rpcUrl: testnet.rpcUrl, server });
  const config = (await client.get_config()).result as unknown as Record<string, unknown>;
  for (const [name, expected] of Object.entries(deployment.config)) {
    const value = config[name];
    const found = value instanceof Uint8Array ? Buffer.from(value).toString("hex") : String(value);
    expect(found === expected, `${name} is ${found}, not ${expected}`);
  }
}

interface Operations {
  _embedded: { records: { transaction_successful: boolean; parameters?: { value: string }[] }[] };
}

/** That the transaction succeeded and called `method` of the RFQ contract, for this RFQ and this supplier. */
async function called(transaction: string, method: string, supplier: string | null): Promise<void> {
  const response = await fetch(`${HORIZON}/transactions/${transaction}/operations`, { signal: AbortSignal.timeout(ANSWER_MS) });
  expect(response.status !== 404, `Stellar has no transaction ${transaction}`);
  if (!response.ok) throw new Error(`Horizon answered ${String(response.status)}`);
  const [operation] = ((await response.json()) as Operations)._embedded.records;
  const given = (operation?.parameters ?? []).map(({ value }): unknown => scValToNative(xdr.ScVal.fromXdr(value, "base64")));
  const [contract, name, first] = given.map((value) => (value instanceof Uint8Array ? Buffer.from(value).toString("hex") : String(value)));
  expect(operation?.transaction_successful === true, `${transaction} failed`);
  expect(contract === testnet.rfqContract && name === method, `${transaction} calls ${String(name)} of ${String(contract)}`);
  if (method === "create_rfq") {
    // The number is the contract's answer, not part of the call: the document of the RFQ tells which one it is
    const { requestHash } = await reader.rfq(example.rfq);
    const isIt = given.some((value) => value instanceof Uint8Array && Buffer.from(value).toString("hex") === requestHash);
    expect(isIt, `${transaction} created another RFQ`);
  } else expect(first === String(example.rfq), `${transaction} is about RFQ ${String(first)}`);
  const isTheirs = supplier === null || given.some((value) => value instanceof Uint8Array && Buffer.from(value).toString("hex") === supplier);
  expect(isTheirs, `${transaction} is about another supplier`);
}

async function isPaid(): Promise<void> {
  const [rfq, bids] = await Promise.all([reader.rfq(example.rfq), reader.bids(example.rfq)]);
  expect(rfq.phase === "paid", `the contract says it is ${rfq.phase}`);
  const bidders = bids.map(({ supplier }) => supplier).sort().join();
  expect(bidders === example.suppliers.map(({ id }) => id).sort().join(), "the quotes are from other suppliers");
  const names = await reader.supplierNames(bids.map(({ supplier }) => supplier));
  for (const { id, name } of example.suppliers) expect(names.get(id) === name, `the contract calls ${name} ${String(names.get(id))}`);
}

async function isSigned(): Promise<void> {
  const result = await checkRecord(testnet, reader, Uint8Array.from(readFileSync(RECORD)));
  expect(result.state === "authentic", `the file is not the one the auditor signed (${result.state})`);
  expect(result.state === "authentic" && result.record.verdict === "PASS", "the verdict is not PASS");
}

const nameOf = (supplier: string | null) => example.suppliers.find(({ id }) => id === supplier)?.name;
const purchase = `RFQ ${String(example.rfq)}`;
const checks: [string, () => Promise<void>][] = [
  ["The RFQ contract runs the code of deployments/testnet/rfq.json", () => hasCode(testnet.rfqContract, deployment.wasmSha256)],
  ["The award verifier runs the code of deployments/testnet/rfq.json", () => hasCode(testnet.awardVerifier, deployment.verifierWasmSha256)],
  ["The RFQ contract has the pool, USDC, verifier, auditor and limits of that file", hasConfig],
  [`${purchase} is paid, with quotes from ${example.suppliers.map(({ name }) => name).join(" and ")}`, isPaid],
  ...example.facts.map(({ kind, supplier, transaction }): [string, () => Promise<void>] => {
    const method = CALLS[kind] ?? kind;
    return [`${purchase}: ${[method, nameOf(supplier)].filter(Boolean).join(", ")}  ${transaction}`, () => called(transaction, method, supplier)];
  }),
  [`The public record of ${purchase} is the file the auditor signed, and says PASS`, isSigned],
];

console.log(`Contract ${testnet.rfqContract} on ${testnet.name}\n`);
const results = await Promise.all(
  checks.map(async ([what, check]) => {
    try {
      await check();
      return { what, mark: "ok  ", why: "" };
    } catch (error) {
      if (error instanceof Mismatch) return { what, mark: "FAIL", why: error.message };
      return { what, mark: "??  ", why: `could not be checked: ${error instanceof Error ? error.message : "no answer"}` };
    }
  }),
);
for (const { what, mark, why } of results) console.log(`${mark} ${what}${why && `\n     ${why}`}`);

const [failed, unknown] = ["FAIL", "??  "].map((mark) => results.filter((result) => result.mark === mark).length);
if (failed) console.log(`\n${String(failed)} of ${String(results.length)} checks failed.`);
else if (unknown) console.log(`\n${String(unknown)} of ${String(results.length)} checks got no answer from the network. Run it again.`);
else console.log(`\nAll ${String(results.length)} checks passed.`);
process.exitCode = failed || unknown ? 1 : 0;
