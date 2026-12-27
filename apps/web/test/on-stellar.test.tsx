import type { RfqStep } from "@terna/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { expect, it } from "vitest";
import example from "../../../deployments/testnet/example.json" with { type: "json" };
import { Steps } from "../src/pages/OnStellar.tsx";

const step = (kind: RfqStep["kind"], supplier: string | null = null): RfqStep => ({
  kind, supplier, transaction: "ab".repeat(32), at: new Date("2026-01-01T00:00:00Z"),
});
const show = (steps: RfqStep[], complete: boolean, copied: boolean, id = 3) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <Steps id={id} history={{ steps, complete, copied }} name={(supplier) => `company ${supplier}`} />
    </MemoryRouter>,
  );
const COPY = "come from the copy Terna&#x27;s server keeps";
const MISSING = "Some steps are missing here";

it("links each step to its transaction, and says nothing else when the network told it all", () => {
  const page = show([step("created"), step("quoted", "x1")], true, false);
  expect(page.match(new RegExp(`/tx/${"ab".repeat(32)}"`, "g"))).toHaveLength(2);
  expect(page).toContain("Sealed quote from company x1");
  for (const text of [COPY, MISSING]) expect(page).not.toContain(text);
});

it("says when it relies on the server's copy, and when a step can be missing", () => {
  expect(show([step("created")], true, true)).toContain(COPY);
  for (const steps of [[], [step("paid")]]) {
    const page = show(steps, false, steps.length > 0);
    expect(page).toContain(MISSING);
    expect(page).not.toContain(COPY);
  }
});

it("leads from a signed audit to the page that verifies it, and offers its record only where that page has it", () => {
  const link = (id?: number) => /href="(\/verify[^"]*)"[^>]*>([^<]+)</.exec(show([step("signed")], true, false, id))?.slice(1);
  expect(link()).toEqual(["/verify", "Verify an audit record"]);
  expect(link(example.rfq)).toEqual([`/verify?rfq=${String(example.rfq)}`, "Verify the audit record of this RFQ"]);
  expect(show([step("paid")], true, false)).not.toContain("/verify");
});
