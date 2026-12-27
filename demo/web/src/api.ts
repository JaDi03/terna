import { ServerError } from "@terna/client";

/** A test company the tour borrows, with the key that opens it. */
export interface BorrowedCompany {
  role: "buyer" | "supplier";
  name: string;
  id: string;
  recoveryKey: string;
}

export interface Loan {
  token: string;
  companies: BorrowedCompany[];
}

export type TopUpStatus = "sent" | "ready" | "already" | "refused" | "unknown";

const ANSWER_MS = 60_000;

/** An answer of the demo's server. The statuses in `expected` are for the caller; any other failure throws. */
export async function ask(path: string, init: RequestInit = {}, expected: number[] = []): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`/demo${path}`, { ...init, signal: AbortSignal.timeout(ANSWER_MS) });
  } catch {
    throw new ServerError("unavailable");
  }
  if (response.ok || expected.includes(response.status)) return response;
  if (response.status === 429) throw new ServerError("limit");
  throw new ServerError(response.status < 500 ? "refused" : "unavailable");
}

export const post = (path: string, token: string, body: unknown = {}, expected: number[] = []): Promise<Response> =>
  ask(path, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }, expected);

/** Null while someone else is on the tour. */
export async function borrow(): Promise<Loan | null> {
  const response = await ask("/runs", { method: "POST" }, [409]);
  return response.ok ? ((await response.json()) as Loan) : null;
}

/** False once the companies are no longer lent to this tour. */
export const renew = async (token: string): Promise<boolean> => (await post("/runs/renew", token, {}, [401])).ok;

export async function giveBack(token: string): Promise<void> {
  await post("/runs/end", token, {}, [401]);
}

/** Asks for test USDC at the company's deposit address. */
export async function topUp(token: string, company: string): Promise<TopUpStatus> {
  const response = await post("/runs/funds", token, { company });
  return ((await response.json()) as { status: TopUpStatus }).status;
}
