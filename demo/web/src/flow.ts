import type { Cheat } from "./cheats.ts";
import { suppliersWith, type Fact, type Stand, type Step } from "./progress.ts";

/** How an attempt to cheat ended: refused by the contract, or without an answer from it. */
export type Tried = Partial<Record<Cheat, "blocked" | "unanswered">>;

export interface FlowNode {
  name: string;
  /** `done` only once the contract announced it. */
  state: "todo" | "working" | "done";
  note: string;
  transaction: string | null;
  blocked: Cheat | null;
}

const NODES: { name: string; step: Step; fact: Fact["kind"]; todo: string; done: string; cheat?: Cheat }[] = [
  { name: "Buyer", step: "create", fact: "created", todo: "Creates the RFQ", done: "RFQ created" },
  { name: "Suppliers", step: "quote", fact: "quoted", todo: "Seal their quotes", done: "Quotes sealed" },
  { name: "drand Lock", step: "wait", fact: "opened", todo: "Keeps them shut", done: "Quotes opened", cheat: "early" },
  { name: "ZK Verifier", step: "award", fact: "awarded", todo: "Checks the price", done: "Lowest price proved", cheat: "higher" },
  { name: "Private Pool", step: "pay", fact: "paid", todo: "Pays the winner", done: "Winner paid", cheat: "less" },
  { name: "Auditor", step: "audit", fact: "signed", todo: "Signs the verdict", done: "Verdict signed" },
];

/** The six parts of a purchase, from what the contract announced and the step under way. */
export function flowOf(facts: Fact[], stand: Stand, invited: number, tried: Tried = {}): FlowNode[] {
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
      blocked: cheat && tried[cheat] === "blocked" ? cheat : null,
    };
  });
}
