import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { checkRecord, RECEIPT_FORMAT } from "@terna/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { expect, it } from "vitest";
import example from "../../../deployments/testnet/example.json" with { type: "json" };
import { network } from "../src/chain.ts";
import { ReceiptResult, type CheckedReceipt } from "../src/pages/ReceiptResult.tsx";
import { Result, Verify } from "../src/pages/Verify.tsx";
import { recordUrl, sampleReceipt, sampleReceiptUrl } from "../src/ui/example.ts";

const served = Uint8Array.from(readFileSync(new URL(`../public${recordUrl}`, import.meta.url)));
const recordHash = createHash("sha256").update(served).digest("hex");
const text = new TextDecoder().decode(served);

const show = (page: React.ReactElement, path = "/verify") => renderToStaticMarkup(<MemoryRouter initialEntries={[path]}>{page}</MemoryRouter>);
/** What the page says of a file when the contract keeps `recordHash`. */
const result = async (file: Uint8Array<ArrayBuffer>, last = { seq: 1, reportHash: "11".repeat(32), recordHash }) => {
  const node = { anchored: () => Promise.resolve(last) };
  return show(<Result check={await checkRecord(network, { nodes: [node, node] }, file)} name="record.json" />);
};
const write = (content: string) => new TextEncoder().encode(content);

it("offers the record of the finished purchase in one click, and its file", () => {
  const page = show(<Verify />);
  expect(page).toContain(`Verify the record of RFQ ${String(example.rfq)}`);
  expect(page).toContain(`href="${recordUrl}" download=`);
  expect(page).not.toContain("Verifying ");
});

it("checks it at once from a link, and only that one", () => {
  expect(show(<Verify />, `/verify?rfq=${String(example.rfq)}`)).toContain("Verifying ");
  for (const other of ["9", "", "<b>"]) expect(show(<Verify />, `/verify?rfq=${other}`)).not.toContain("Verifying ");
});

it("shows what an authentic record says, with its transactions", async () => {
  const page = await result(served);
  expect(page).toContain("Authentic");
  expect(page).toContain("PASS");
  expect(page).toContain("Demo Supplier East");
  for (const what of ["awarded", "paid"]) {
    expect(page).toContain(`/tx/${example.facts.find(({ kind }) => kind === what)?.transaction ?? "none"}"`);
  }
});

it("repeats nothing of a file that was changed", async () => {
  const page = await result(write(text.replaceAll("Demo Supplier East", "Someone Else")));
  expect(page).toContain("Not the signed file");
  expect(page).not.toContain("Someone Else");
  expect(page).not.toContain("Authentic");
  expect(page).not.toContain("PASS");
});

it("links to nothing but transactions, and shows text as text, whatever the auditor signed", async () => {
  const file = write(text.replaceAll(/"transaction": "\w+"/g, '"transaction": "javascript:alert(1)"').replaceAll("Demo Supplier East", "<img src=x>"));
  const signed = { seq: 1, reportHash: "11".repeat(32), recordHash: createHash("sha256").update(file).digest("hex") };
  const page = await result(file, signed);
  expect(page).toContain("Authentic");
  expect(page).not.toContain("javascript:");
  expect(page).not.toContain("<img");
});

const PAID = "e8".repeat(32);
const receipt = (result: Partial<CheckedReceipt>, name = "receipt.json") => {
  const check = { state: "authentic", rfq: 28, supplier: "56".repeat(32), amount: 30_000_000n } as const;
  return show(<ReceiptResult result={{ check, supplier: "Tour Supplier 1", payment: PAID, ...result }} name={name} />);
};

it("offers a sample payment receipt in one click, its file and its link", () => {
  const page = show(<Verify />);
  expect(page).toContain("Verify a sample payment receipt");
  expect(page).toContain(`href="${sampleReceiptUrl}" download="${sampleReceipt}"`);
  expect(show(<Verify />, `/verify?receipt=${String(example.receipt)}`)).toContain(`Verifying ${sampleReceipt}`);
  expect(show(<Verify />, "/verify?receipt=8")).not.toContain("Verifying ");
  // The purchase of the README keeps its prices sealed
  expect(example.receipt).not.toBe(example.rfq);
  expect(JSON.parse(readFileSync(new URL(`../public${sampleReceiptUrl}`, import.meta.url), "utf8"))).toMatchObject({ format: RECEIPT_FORMAT, rfq: example.receipt });
});

it("checks at once the receipt its winner brings from its own page, and nothing else a page could leave there", () => {
  const open = (state: unknown) =>
    renderToStaticMarkup(<MemoryRouter initialEntries={[{ pathname: "/verify", state }]}><Verify /></MemoryRouter>);
  expect(open({ receipt: "{}", name: "mine.json" })).toContain("Verifying mine.json");
  for (const state of [null, {}, "receipt", { receipt: 1, name: "a" }, { receipt: "{}" }]) expect(open(state)).not.toContain("Verifying ");
});

it("shows who was paid, how much and where, and says so when the transaction is not at hand", () => {
  const page = receipt({});
  for (const what of ["Payment receipt verified", "3.00 USDC", "Tour Supplier 1", `/tx/${PAID}"`]) expect(page).toContain(what);
  expect(receipt({ payment: null })).toContain("could not be looked up");
  expect(receipt({ payment: "javascript:alert(1)", supplier: "<img src=x>" })).not.toMatch(/javascript:|<img/);
});

it("repeats no amount of a receipt that does not verify", () => {
  const invalid = receipt({ check: { state: "invalid", rfq: 28 }, supplier: null, payment: null });
  expect(invalid).toContain("Receipt not valid");
  expect(invalid).toContain("for RFQ 28");
  const unpaid = receipt({ check: { state: "unpaid", rfq: 28 }, supplier: null, payment: null });
  expect(unpaid).toContain("RFQ 28 is not paid");
  for (const page of [invalid, unpaid]) expect(page).not.toMatch(/USDC|verified/);
});
