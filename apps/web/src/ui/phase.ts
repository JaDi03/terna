import type { Phase } from "@terna/client";

export const PHASES: Record<Phase, { label: string; meaning: string }> = {
  open: { label: "Open", meaning: "Suppliers can send quotes. Nobody can read a quote yet, not even the buyer." },
  opening: { label: "Quotes closed", meaning: "No more quotes. The quotes open about 30 seconds after the deadline, once drand publishes the signature. This page keeps looking." },
  closed: { label: "Under review", meaning: "Only the buyer and the auditor can read the quotes. The buyer has 7 days from the deadline to award the RFQ." },
  awarded: { label: "Awarded", meaning: "The contract checked the proof that the winner has the lowest quote the buyer did not mark invalid. Payment is pending." },
  paid: { label: "Paid", meaning: "The winner received exactly what it offered." },
  void: { label: "No award", meaning: "The RFQ ended without a winner. Deposits of valid quotes can be recovered." },
  cancelled: { label: "Cancelled", meaning: "The buyer cancelled the RFQ. Security deposits can be recovered." },
};
