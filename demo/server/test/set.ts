import { recoveryKeyOf } from "@terna/client";
import { COMPANIES, companyFrom, everyone, type DemoSet } from "../src/companies.ts";

/** A set of new companies, never the ones of a real demo. */
export async function newSet(): Promise<DemoSet> {
  const companies = await Promise.all(
    COMPANIES.map(async ({ role, name }) => companyFrom(role, name, await recoveryKeyOf(crypto.getRandomValues(new Uint8Array(32))))),
  );
  const [buyer, ...suppliers] = companies;
  if (!buyer) throw new Error("no buyer");
  return { buyer, suppliers };
}

export const idsOf = (set: DemoSet): string[] => everyone(set).map(({ id }) => id);
