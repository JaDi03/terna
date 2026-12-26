import { isCompanyName } from "@terna/client";

const NAME = "terna/company-name/";

/** The name a company goes by in this browser. A buyer's is not sent anywhere. */
export function savedName(company: string): string | null {
  const name = localStorage.getItem(NAME + company);
  return name !== null && isCompanyName(name) ? name : null;
}

export function saveName(company: string, name: string): void {
  localStorage.setItem(NAME + company, name);
}
