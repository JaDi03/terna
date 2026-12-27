import { companyId, deriveCompanyKeys, readRecoveryKey, type RfqView } from "@terna/client";

export type DemoRole = "buyer" | "supplier";

/** A test company the tour borrows. Its key goes to the browser of whoever takes the tour. */
export interface DemoCompany {
  role: DemoRole;
  name: string;
  id: string;
  recoveryKey: string;
  /** The Stellar account it deposits from. */
  account: string;
  encryptionSeed: Uint8Array<ArrayBuffer>;
}

/** One buyer and the suppliers it invites. */
export interface DemoSet {
  buyer: DemoCompany;
  suppliers: DemoCompany[];
}

/** By the variable that holds the recovery key of each company. */
export const COMPANIES = [
  { variable: "DEMO_BUYER_KEY", role: "buyer", name: "Tour Buyer" },
  { variable: "DEMO_SUPPLIER_1_KEY", role: "supplier", name: "Tour Supplier 1" },
  { variable: "DEMO_SUPPLIER_2_KEY", role: "supplier", name: "Tour Supplier 2" },
] as const;

export async function companyFrom(role: DemoRole, name: string, recoveryKey: string): Promise<DemoCompany> {
  const keys = await deriveCompanyKeys(await readRecoveryKey(recoveryKey));
  return { role, name, id: companyId(keys), recoveryKey, account: keys.account.publicKey(), encryptionSeed: keys.encryptionSeed };
}

export const everyone = ({ buyer, suppliers }: DemoSet): DemoCompany[] => [buyer, ...suppliers];

/** Whether the RFQ is between companies of the set and nobody else. */
export function isDemoRfq({ buyer, suppliers }: DemoSet, rfq: Pick<RfqView, "buyer" | "invited">): boolean {
  const ids = suppliers.map(({ id }) => id);
  return rfq.buyer === buyer.id && rfq.invited.length > 0 && rfq.invited.every((id) => ids.includes(id));
}
