import { expect, it } from "vitest";
import { stopsAtReload, type Run } from "../src/run.ts";

const run: Run = { token: "", companies: [], since: 0, before: null, rfq: null, auto: true, tried: {}, over: false };

it("asks before going on after a reload, unless the person moves each step or it is over", () => {
  expect(stopsAtReload(run)).toBe(true);
  expect(stopsAtReload({ ...run, auto: false })).toBe(false);
  expect(stopsAtReload({ ...run, over: true })).toBe(false);
  expect(stopsAtReload(null)).toBe(false);
});
