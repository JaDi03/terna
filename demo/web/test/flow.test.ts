import { describe, expect, it } from "vitest";
import example from "../../../deployments/testnet/example.json" with { type: "json" };
import { flowOf } from "../src/flow.ts";
import type { Fact, Stand } from "../src/progress.ts";

const fact = (kind: Fact["kind"], supplier: string | null = null): Fact => ({ kind, supplier, transaction: `tx-${kind}` });
const states = (facts: Fact[], stand: Stand, invited: number) => flowOf(facts, stand, invited, null).map(({ state }) => state);

describe("the diagram", () => {
  it("marks a part done only when the contract announced it", () => {
    expect(states([], "create", 2)).toEqual(["working", "todo", "todo", "todo", "todo", "todo"]);
    const created = [fact("created")];
    expect(states(created, "quote", 2)).toEqual(["done", "working", "todo", "todo", "todo", "todo"]);
    const quoted = [...created, fact("quoted", "a"), fact("quoted", "b")];
    expect(states(quoted, "wait", 2)).toEqual(["done", "done", "working", "todo", "todo", "todo"]);
    const all = [...quoted, fact("opened"), fact("awarded"), fact("paid"), fact("signed")];
    expect(states(all, "deposits", 2)).toEqual(Array(6).fill("done"));
    expect(flowOf(all, "deposits", 2, null)[4]).toMatchObject({ name: "Private Pool", note: "Winner paid", transaction: "tx-paid" });
  });

  it("counts the quotes while one is missing, and goes on without it once it cannot come", () => {
    const one = [fact("created"), fact("quoted", "a")];
    expect(flowOf(one, "quote", 2, null)[1]).toMatchObject({ state: "working", note: "1 of 2 sealed", transaction: null });
    expect(flowOf(one, "wait", 2, null)[1]).toMatchObject({ state: "done" });
  });

  it("announces each security test on its part before it is made, and then says how it ended", () => {
    const tests = (...args: Parameters<typeof flowOf>) => flowOf(...args).flatMap(({ test }) => (test ? [test.state] : []));
    const created = [fact("created")];
    expect(tests(created, "quote", 2, {})).toEqual(["planned", "planned", "planned"]);
    expect(tests(created, "wait", 2, {}, "early")).toEqual(["running", "planned", "planned"]);
    expect(tests(created, "award", 2, { early: "passed", higher: "unanswered", less: "failed" })).toEqual(["passed", "unanswered", "failed"]);
    expect(tests([...created, fact("opened")], "award", 2, {})).toEqual(["skipped", "planned", "planned"]);
    expect(tests(created, "wait", 2, null)).toEqual([]);
  });

  it("starts with a purchase that is complete", () => {
    expect(states(example.facts as Fact[], "done", example.suppliers.length)).toEqual(Array(6).fill("done"));
    expect(example.facts.every(({ transaction }) => /^[0-9a-f]{64}$/.test(transaction))).toBe(true);
  });
});
