import { nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import { eventsSince, type Network } from "@terna/client";

const OF_THE_RFQ = {
  rfq_created: "created",
  rfq_closed: "opened",
  rfq_awarded: "awarded",
  rfq_paid: "paid",
  audit_anchored: "signed",
  rfq_void: "void",
  rfq_cancelled: "cancelled",
} as const;
const OF_A_SUPPLIER = { bid_submitted: "quoted", bond_refunded: "refunded" } as const;
const KINDS = { ...OF_THE_RFQ, ...OF_A_SUPPLIER };

/** Something the contract announced about the RFQ of the tour. */
export interface Fact {
  kind: (typeof KINDS)[keyof typeof KINDS];
  /** The supplier it is about, when it is about one. */
  supplier: string | null;
  transaction: string;
}

export type Step = "create" | "quote" | "wait" | "award" | "pay" | "audit" | "deposits";
/** `late`: no quote can get in any more. `ended`: it closed without a winner. */
export type Stand = Step | "late" | "ended" | "done";

export const STEPS: Step[] = ["create", "quote", "wait", "award", "pay", "audit", "deposits"];

/** The app takes no quote with less than a minute left, and signing in comes before. */
const QUOTE_MS = 70_000;
/** An RFQ of the tour has fewer than ten. */
const MOST = 20;
/** The network's limit for one search. */
const TOPICS = 5;

const bytesOf = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
const hexOf = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** Everything the contract announced about an RFQ, in order. The transactions the tour shows come from here. */
export async function readFacts(
  network: Pick<Network, "rpcUrl" | "rfqContract">,
  id: number,
  suppliers: string[],
  since: Date,
): Promise<Fact[]> {
  const rfq = nativeToScVal(BigInt(id), { type: "u64" });
  const topics = [
    ...Object.keys(OF_THE_RFQ).map((name) => [xdr.ScVal.scvSymbol(name), rfq]),
    ...Object.keys(OF_A_SUPPLIER).flatMap((name) =>
      suppliers.map((supplier) => [xdr.ScVal.scvSymbol(name), rfq, xdr.ScVal.scvBytes(bytesOf(supplier))]),
    ),
  ];
  const groups = Array.from({ length: Math.ceil(topics.length / TOPICS) }, (_, i) => topics.slice(i * TOPICS, (i + 1) * TOPICS));
  const found = (await Promise.all(groups.map((group) => eventsSince(network, network.rfqContract, group, since, MOST)))).flat();
  return found
    .toSorted((a, b) => (a.id < b.id ? -1 : 1))
    .map(({ topic, txHash }) => {
      const [name, , supplier] = topic.map((part) => scValToNative(part) as unknown);
      return {
        kind: KINDS[name as keyof typeof KINDS],
        supplier: supplier instanceof Uint8Array ? hexOf(supplier) : null,
        transaction: txHash,
      };
    });
}

export const suppliersWith = (facts: Fact[], kind: Fact["kind"]): string[] =>
  facts.flatMap((fact) => (fact.kind === kind && fact.supplier !== null ? [fact.supplier] : []));

/** Where the tour stands, from the contract alone: also after a reload, or when the person used the page's own buttons. */
export function standOf(rfq: { closesAt: number } | null, facts: Fact[], suppliers: string[], now: number): Stand {
  if (!rfq) return "create";
  const has = (kind: Fact["kind"]) => facts.some((fact) => fact.kind === kind);
  if (has("void") || has("cancelled")) return "ended";
  const quoted = suppliersWith(facts, "quoted");
  const missing = suppliers.filter((id) => !quoted.includes(id)).length;
  if (!has("opened") && missing > 0 && rfq.closesAt - now >= QUOTE_MS) return "quote";
  if (quoted.length === 0) return "late";
  if (!has("opened")) return "wait";
  if (!has("awarded")) return "award";
  if (!has("paid")) return "pay";
  if (!has("signed")) return "audit";
  const refunded = suppliersWith(facts, "refunded");
  return quoted.every((id) => refunded.includes(id)) ? "done" : "deposits";
}
