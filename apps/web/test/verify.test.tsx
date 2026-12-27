import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { checkRecord } from "@terna/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { expect, it } from "vitest";
import example from "../../../deployments/testnet/example.json" with { type: "json" };
import { network } from "../src/chain.ts";
import { Result, Verify } from "../src/pages/Verify.tsx";
import { recordUrl } from "../src/ui/example.ts";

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
  expect(page).not.toContain("Asking two Stellar nodes");
});

it("checks it at once from a link, and only that one", () => {
  expect(show(<Verify />, `/verify?rfq=${String(example.rfq)}`)).toContain("Asking two Stellar nodes");
  for (const other of ["9", "", "<b>"]) expect(show(<Verify />, `/verify?rfq=${other}`)).not.toContain("Asking two Stellar nodes");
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
