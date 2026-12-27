import type { Cheat } from "./cheats.ts";
import { suppliersWith, type Fact, type Stand, type Step } from "./progress.ts";

/** How a security test ended. It passes when the contract blocks the attempt, and fails when it would let it through. */
export type TestResult = "passed" | "failed" | "unanswered";
export type Tried = Partial<Record<Cheat, TestResult>>;

export interface FlowNode {
  name: string;
  /** `done` only once the contract announced it. */
  state: "todo" | "working" | "done";
  note: string;
  transaction: string | null;
  /** The security test made on this part. */
  test: { cheat: Cheat; state: "planned" | "running" | "skipped" | TestResult } | null;
}

const NODES: { name: string; step: Step; fact: Fact["kind"]; todo: string; done: string; cheat?: Cheat }[] = [
  { name: "Buyer", step: "create", fact: "created", todo: "Creates the RFQ", done: "RFQ created" },
  { name: "Suppliers", step: "quote", fact: "quoted", todo: "Seal their quotes", done: "Quotes sealed" },
  { name: "drand Lock", step: "wait", fact: "opened", todo: "Keeps them shut", done: "Quotes opened", cheat: "early" },
  { name: "ZK Verifier", step: "award", fact: "awarded", todo: "Checks the price", done: "Lowest price proved", cheat: "higher" },
  { name: "Private Pool", step: "pay", fact: "paid", todo: "Pays the winner", done: "Winner paid", cheat: "less" },
  { name: "Auditor", step: "audit", fact: "signed", todo: "Signs the verdict", done: "Verdict signed" },
];

/** The six parts of a purchase, from what the contract announced and the step under way. `tried` is null for one without tests. */
export function flowOf(facts: Fact[], stand: Stand, invited: number, tried: Tried | null, testing: Cheat | null = null): FlowNode[] {
  return NODES.map(({ name, step, fact, todo, done, cheat }) => {
    const found = facts.filter(({ kind }) => kind === fact);
    const quotes = suppliersWith(facts, "quoted").length;
    // One quote of two is not the end of that step, unless no other can come
    const partial = fact === "quoted" && quotes < invited && stand === "quote";
    const isDone = found.length > 0 && !partial;
    return {
      name,
      state: isDone ? "done" : step === stand ? "working" : "todo",
      note: isDone ? done : partial && quotes > 0 ? `${String(quotes)} of ${String(invited)} sealed` : todo,
      transaction: isDone ? (found.at(-1)?.transaction ?? null) : null,
      test: cheat && tried ? { cheat, state: tried[cheat] ?? (testing === cheat ? "running" : isDone ? "skipped" : "planned") } : null,
    };
  });
}
