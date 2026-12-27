import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import example from "../../../deployments/testnet/example.json" with { type: "json" };
import { checkRecord } from "../src/check-record.ts";
import { testnet } from "../src/network.ts";
import { WitnessError } from "../src/nodes.ts";

type Signed = { seq: number; reportHash: string; recordHash: string } | null;
const file = Uint8Array.from(readFileSync(new URL("../../../apps/web/public/records/terna-rfq-8-record.json", import.meta.url)));
/** What the contract keeps for RFQ 8. */
const RECORD = "571fca8cda09ac7288c3ab6e3c738725abea71b984f487a03ccd005c3140b3e9";
const signed = { seq: 1, reportHash: "11".repeat(32), recordHash: RECORD };

const check = (bytes: Uint8Array<ArrayBuffer>, answers: Signed[] = [signed, signed]) =>
  checkRecord(testnet, { nodes: answers.map((answer) => ({ anchored: () => Promise.resolve(answer) })) }, bytes);
const write = (value: unknown) => new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));
const text = new TextDecoder().decode(file);
const content = JSON.parse(text) as Record<string, unknown>;

it("recognizes the record of the finished purchase, as this repository keeps it", async () => {
  const result = await check(file);
  expect(result).toMatchObject({ state: "authentic", confidential: false, hash: RECORD, record: { rfq: example.rfq, verdict: "PASS" } });
});

it("does not accept a file with one byte changed", async () => {
  for (const at of [0, text.indexOf("PASS"), file.length - 1]) {
    const altered = Uint8Array.from(file);
    // A space, so that the file can still be read where JSON allows one
    altered[at] = 0x20;
    expect((await check(altered)).state, String(at)).not.toBe("authentic");
  }
  expect(await check(write(text.replace("PASS", "FRAUD DETECTED")))).toMatchObject({ state: "changed", rfq: 8, signed: RECORD });
  expect((await check(write(text.replaceAll("\n", "\r\n")))).state).toBe("changed");
});

it("checks a report against the report's hash, never against the record's", async () => {
  const report = write({ ...content, format: "terna-audit-report/v1" });
  const reportHash = createHash("sha256").update(report).digest("hex");
  const last = { ...signed, reportHash };
  expect(await check(report, [last, last])).toMatchObject({ state: "authentic", confidential: true });
  const crossed = { ...signed, recordHash: reportHash };
  expect((await check(report, [crossed, crossed])).state).toBe("changed");
});

it("says when the auditor has signed nothing", async () => {
  expect(await check(file, [null, null])).toEqual({ state: "unsigned", rfq: 8 });
});

it("gives no answer when two nodes do not say the same", async () => {
  await expect(check(file, [signed, { ...signed, recordHash: "00".repeat(32) }])).rejects.toThrow(WitnessError);
  await expect(check(file, [signed, null])).rejects.toThrow(WitnessError);
  await expect(check(file, [signed])).rejects.toThrow(WitnessError);
});

it("does not take a file of another contract, another network or another kind", async () => {
  for (const change of [{ contract: testnet.poolContract }, { network: "Public Global Stellar Network ; September 2015" }]) {
    expect(await check(write({ ...content, ...change }))).toEqual({ state: "other-contract" });
  }
  const others = ["", "no JSON", "null", "[]", "8", {}, { ...content, format: "other" }];
  const numbers = ["8", 0, -1, 1.5, 1e300, null].map((rfq) => ({ ...content, rfq }));
  for (const other of [...others, ...numbers]) expect(await check(write(other))).toEqual({ state: "not-a-record" });
});
