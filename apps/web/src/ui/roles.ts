import type { RfqView } from "@terna/client";

export type SupplierStatus = "approved" | "contact-missing" | "waiting" | "not-applied" | "removed";

interface Supplier {
  approved: boolean;
  /** The name on the contract, kept after a removal. */
  approvedName: string | null;
  /** The name this copy of Terna's server received with the application. */
  askedName: string | null;
}

export function supplierStatus({ approved, approvedName, askedName }: Supplier): SupplierStatus {
  if (approved) return askedName === null ? "contact-missing" : "approved";
  if (approvedName !== null) return "removed";
  return askedName === null ? "not-applied" : "waiting";
}

type Parties = Pick<RfqView, "buyer" | "invited">;

/** Splits RFQs by what the company is in each one. Without a company, all of them are of others. */
export function byRole<T extends Parties>(rfqs: T[], company: string | null): { buying: T[]; invited: T[]; others: T[] } {
  const groups = { buying: [] as T[], invited: [] as T[], others: [] as T[] };
  for (const rfq of rfqs) {
    const role = company === null ? "others" : rfq.buyer === company ? "buying" : rfq.invited.includes(company) ? "invited" : "others";
    groups[role].push(rfq);
  }
  return groups;
}
