import type { Cheat } from "./cheats.ts";
import type { Fact, Step } from "./progress.ts";

export interface Words {
  title: string;
  line: string;
  action: string | null;
}

export const WORDS: Record<Step, Words> = {
  create: {
    title: "The buyer creates a sealed RFQ",
    line: "It asks for 3 rack PDUs and seals a maximum of 5 USDC. Suppliers learn that there is a maximum, never how much.",
    action: "Create the RFQ",
  },
  quote: {
    title: "Two suppliers send sealed quotes",
    line: "One asks 3.00 USDC, the other 3.50. Nobody can read a price before the deadline, not even the buyer.",
    action: "Send both quotes",
  },
  wait: {
    title: "The quotes stay locked until the deadline",
    line: "drand, a public network, publishes the key that opens them about 30 seconds after it.",
    action: null,
  },
  award: {
    title: "The buyer awards the lowest price",
    line: "The contract only accepts a winner with proof that its price is the lowest. The proof shows no price.",
    action: "Award the RFQ",
  },
  pay: {
    title: "The buyer pays the winner",
    line: "The contract accepts one payment: this exact price, to this supplier. Nobody else sees the amount.",
    action: "Pay the winner",
  },
  audit: {
    title: "The auditor checks everything",
    line: "It opens every quote again, compares it with what the buyer did, and signs the verdict. In this tour the demo's server holds the auditor's keys.",
    action: "Audit and sign",
  },
  deposits: {
    title: "The suppliers get their deposits back",
    line: "Each one left 1 USDC that it loses if its quote does not open. Theirs opened.",
    action: "Return the deposits",
  },
};

export const AGAIN: Record<"late" | "ended", Words> = {
  late: {
    title: "The deadline is too close",
    line: "There is no time left to seal and send a quote for this RFQ. Create another one to go on.",
    action: "Create another RFQ",
  },
  ended: {
    title: "This RFQ has no winner",
    line: "It was cancelled or closed without an award. Create another one to go on.",
    action: "Create another RFQ",
  },
};

export const FACTS: Record<Fact["kind"], string> = {
  created: "RFQ created",
  quoted: "Sealed quote",
  opened: "Quotes opened",
  awarded: "RFQ awarded",
  paid: "Winner paid",
  signed: "Verdict signed",
  refunded: "Deposit returned",
  void: "Closed without a winner",
  cancelled: "RFQ cancelled",
};

/** The tour's security tests, in order: attempts to cheat that the contract has to block. */
export const TESTS: Record<Cheat, { number: number; name: string; trying: string; passed: string }> = {
  early: { number: 1, name: "Open quotes early", trying: "trying to open quotes early", passed: "contract blocked early open" },
  higher: { number: 2, name: "Award the higher price", trying: "trying to award the higher price", passed: "contract blocked award to the higher price" },
  less: { number: 3, name: "Pay less than the quote", trying: "trying to pay less than the quote", passed: "contract blocked the short payment" },
};

export const testName = (cheat: Cheat): string => `Security test ${String(TESTS[cheat].number)}/${String(Object.keys(TESTS).length)}`;
