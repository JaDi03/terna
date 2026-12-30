import { expect, it } from "vitest";
import { isStray, stopsAtReload, type Run } from "../src/run.ts";

const run: Run = { token: "", companies: [], since: 0, before: null, rfq: null, auto: true, tried: {}, over: false };

it("asks before going on after a reload, unless the person moves each step or it is over", () => {
  expect(stopsAtReload(run)).toBe(true);
  expect(stopsAtReload({ ...run, auto: false })).toBe(false);
  expect(stopsAtReload({ ...run, over: true })).toBe(false);
  expect(stopsAtReload(null)).toBe(false);
});

it("knows a company left signed in by a reload of its last step, and only one the tour lent", () => {
  const over: Run = { ...run, over: true, companies: [{ role: "supplier", name: "Supplier", id: "bb", recoveryKey: "" }] };
  expect(isStray(over, "bb")).toBe(true);
  expect(isStray(over, "cc")).toBe(false);
  expect(isStray(over, null)).toBe(false);
  expect(isStray({ ...over, over: false }, "bb")).toBe(false);
  expect(isStray(null, "bb")).toBe(false);
});
