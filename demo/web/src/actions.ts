import { companyId, deriveCompanyKeys, formatUsdc, openBids, parseUsdc, readRecoveryKey, type CompanyKeys } from "@terna/client";
import { network, reader, server } from "@terna/web/chain.ts";
import type { PoolState } from "@terna/web/session/pool.ts";
import { topUp, type BorrowedCompany } from "./api.ts";
import { BALANCE_MS, openPrivateBalance } from "./balance.ts";
import { attempt, REFUSALS, type Cheat, type Target } from "./cheats.ts";
import { element, field, invite, link, pause, press, show, Stuck, text, type, waitFor } from "./drive.ts";
import { suppliersWith, type Fact, type Step } from "./progress.ts";
import type { Run } from "./run.ts";
import { testName } from "./words.ts";

/** What is bought in the tour. The person can change it before it is sent. */
const ORDER = {
  title: "Metered rack PDUs",
  quantity: "3 units",
  specifications: "230 V, 32 A, metered per outlet",
  delivery: "Within 30 days",
};
/** What the rest of the tour counts on. */
const TERMS = { bond: "1", ceiling: "5" };
/** What each supplier asks, in the order they are borrowed. */
const PRICES = ["3", "3.5"];

/** From sending the form to the deadline, before rounding up: both quotes fit, with a minute to read. The app asks for two minutes. */
const OPEN_MS = 130_000;
const MINUTE_MS = 60_000;
const PAGE_MS = 30_000;
const STELLAR_MS = 150_000;
const READ_MS = 3000;

/** What the tour needs from the app around it. */
export interface Hands {
  session: () => CompanyKeys | null;
  pool: () => PoolState;
  reopenPool: () => Promise<void>;
  start: (secret: Uint8Array<ArrayBuffer>, name: string) => Promise<void>;
  signOut: () => void;
  audit: (token: string | null) => void;
  go: (path: string) => void;
  say: (what: string) => void;
}

export const buyerOf = ({ companies }: Pick<Run, "companies">): BorrowedCompany => {
  const buyer = companies.find(({ role }) => role === "buyer");
  if (!buyer) throw new Error("the tour has no buyer");
  return buyer;
};
export const suppliersOf = ({ companies }: Pick<Run, "companies">): BorrowedCompany[] => companies.filter(({ role }) => role === "supplier");

const units = (amount: string) => parseUsdc(amount) ?? 0n;

/** Opens a page from scratch, so nothing of an earlier try is left on it. */
export async function open(hands: Hands, path: string): Promise<void> {
  if (location.pathname === path.split("?")[0]) {
    hands.go("/rfqs");
    await pause(50);
  }
  hands.go(path);
  await pause(50);
  scrollTo(0, 0);
}

/** A copy of Terna that never saw these suppliers has no key to write to them. */
export async function introduce(suppliers: BorrowedCompany[]): Promise<void> {
  const known = await server.suppliers();
  for (const { id, name, recoveryKey } of suppliers) {
    if (!known.has(id)) await server.askToSupply(await deriveCompanyKeys(await readRecoveryKey(recoveryKey)), name);
  }
}

export async function signIn(hands: Hands, { id, name, recoveryKey }: BorrowedCompany): Promise<void> {
  const session = hands.session();
  if (session && companyId(session) === id) return;
  hands.say(`Signing in as ${name}`);
  hands.audit(null);
  await hands.start(await readRecoveryKey(recoveryKey), name);
  await waitFor(() => {
    const now = hands.session();
    return now && companyId(now) === id;
  }, PAGE_MS);
}

/** The company's private balance, once it is open. */
function openBalance(hands: Hands, { name }: BorrowedCompany): Promise<Extract<PoolState, { state: "ready" }>> {
  if (hands.pool().state !== "ready") hands.say(`Opening the balance of ${name}`);
  return openPrivateBalance(hands.pool, hands.reopenPool);
}

/** Waits for the private balance, and adds test USDC when it holds less than `needed`. */
async function withFunds(hands: Hands, token: string, company: BorrowedCompany, needed: bigint): Promise<void> {
  const { balance } = await openBalance(hands, company);
  if (balance >= needed) return;

  hands.say(`Adding test USDC to ${company.name}`);
  await open(hands, "/wallet");
  const shown = await waitFor(() => (field("amount")() || text(/The smallest deposit is/)() ? "active" : text(/Activate your wallet/)() && "new"), PAGE_MS);
  if (shown === "new") {
    await press(/^Activate wallet$/, PAGE_MS);
    await waitFor(text(/Not private yet/), PAGE_MS);
  }
  const status = await topUp(token, company.id);
  if (status === "refused") throw new Stuck();
  // Read again: the money arrived after the page did
  await open(hands, "/wallet");
  const available = await waitFor(() => /Not private yet\s*([\d,.]+) USDC/.exec(document.querySelector("main")?.textContent ?? "")?.[1], PAGE_MS);
  await type("amount", available.replaceAll(",", ""));
  await press(/^Deposit$/, PAGE_MS);
  await waitFor(text(/Deposited\./), STELLAR_MS);
  await waitFor(() => {
    const pool = hands.pool();
    return pool.state === "ready" && pool.balance >= needed;
  }, PAGE_MS);
}

/** The value a datetime-local field takes: whole minutes, in the person's own time zone. */
function deadline(): string {
  const at = new Date(Math.ceil((Date.now() + OPEN_MS) / MINUTE_MS) * MINUTE_MS);
  return new Date(at.getTime() - at.getTimezoneOffset() * MINUTE_MS).toISOString().slice(0, 16);
}

/** The RFQ the tour created, once it is on the contract. */
export async function findRfq(run: Run): Promise<Run["rfq"]> {
  if (run.before === null) return null;
  const { total, rfqs } = await reader.latest(Math.max(1, Math.min(10, (await reader.count()) - run.before)));
  const own = total > run.before ? rfqs.findLast((rfq) => rfq.id > (run.before ?? 0) && rfq.buyer === buyerOf(run).id) : undefined;
  return own ? { id: own.id, closesAt: own.closesAt.getTime() } : null;
}

/** Fills in the RFQ, and leaves alone what is already written. */
export async function draft(hands: Hands, run: Run): Promise<void> {
  for (const [name, value] of Object.entries({ ...ORDER, ...TERMS })) {
    const input = await waitFor(field(name), PAGE_MS);
    if (input.value.trim() === "" || (name in TERMS && input.value !== value)) await type(name, value);
  }
  await invite(suppliersOf(run).map(({ id }) => id), PAGE_MS);
}

async function create(hands: Hands, run: Run): Promise<void> {
  const buyer = buyerOf(run);
  await signIn(hands, buyer);
  await withFunds(hands, run.token, buyer, units(PRICES.at(-1) ?? "0"));
  hands.say("Filling in the RFQ");
  if (location.pathname !== "/rfqs/new" || !field("title")()) await open(hands, "/rfqs/new");
  await draft(hands, run);
  await type("closesAt", deadline());
  hands.say("Sealing the RFQ and sending it to Stellar");
  await press(/^Create RFQ$/, PAGE_MS);
  await waitFor(text(/RFQ \d+ is live/), STELLAR_MS);
}

async function quote(hands: Hands, run: Run, path: string, facts: Fact[]): Promise<void> {
  const quoted = suppliersWith(facts, "quoted");
  for (const [i, supplier] of suppliersOf(run).entries()) {
    if (quoted.includes(supplier.id)) continue;
    const price = PRICES[i] ?? "4";
    await signIn(hands, supplier);
    await open(hands, path);
    await withFunds(hands, run.token, supplier, units(TERMS.bond));
    if (location.pathname !== path) await open(hands, path);
    hands.say(`${supplier.name} asks ${formatUsdc(units(price))} USDC`);
    await type("price", price, PAGE_MS);
    await press(/^Review quote$/, PAGE_MS);
    await pause(READ_MS / 2);
    await press(/^Submit quote$/, PAGE_MS);
    hands.say(`Sealing the quote of ${supplier.name}`);
    await waitFor(text(/Your quote is in\./), STELLAR_MS);
  }
  // The buyer waits for the deadline on the same page
  await signIn(hands, buyerOf(run));
  scrollTo(0, 0);
}

async function decide(hands: Hands, run: Run, path: string, label: RegExp, done: RegExp, saying: string): Promise<void> {
  await signIn(hands, buyerOf(run));
  // The page only draws the button over an open balance
  await openBalance(hands, buyerOf(run));
  if (location.pathname !== path) await open(hands, path);
  hands.say(saying);
  await press(label, BALANCE_MS);
  await waitFor(text(done), STELLAR_MS);
}

async function audit(hands: Hands, run: Run, id: number): Promise<void> {
  hands.signOut();
  hands.audit(run.token);
  hands.say("Opening every quote with the auditor's key");
  await open(hands, `/auditor?rfq=${String(id)}`);
  const verdict = await waitFor(element(".verdict"), STELLAR_MS);
  show(verdict);
  await pause(READ_MS);
  hands.say("Signing the verdict");
  await press(/^Sign and publish the fingerprints$/, PAGE_MS);
  await waitFor(text(/Signed by the auditor and on Stellar/), STELLAR_MS);
}

async function deposits(hands: Hands, run: Run, path: string, facts: Fact[]): Promise<void> {
  const waiting = suppliersWith(facts, "quoted").filter((id) => !suppliersWith(facts, "refunded").includes(id));
  for (const supplier of suppliersOf(run)) {
    if (!waiting.includes(supplier.id)) continue;
    await signIn(hands, supplier);
    await openBalance(hands, supplier);
    await open(hands, path);
    hands.say(`${supplier.name} takes its deposit back`);
    await press(/^Get .* back$/, BALANCE_MS);
    await waitFor(text(/USDC is (back )?in your private balance/), STELLAR_MS);
  }
}

/** The winner of the RFQ `id` makes its payment receipt, and the page anyone can use checks it. */
export async function receipt(hands: Hands, companies: BorrowedCompany[], id: number, onOpen: () => void): Promise<void> {
  const { winner } = await reader.rfq(id);
  const company = companies.find((one) => one.id === winner);
  if (!company) throw new Stuck();
  await signIn(hands, company);
  await openBalance(hands, company);
  onOpen();
  await open(hands, `/rfqs/${String(id)}`);
  hands.say(`${company.name} proves what it was paid`);
  await press(/^Download payment receipt$/, BALANCE_MS);
  await waitFor(text(/Receipt downloaded\./), STELLAR_MS);
  hands.say("Checking the receipt as anyone can");
  (await waitFor(link(/^Preview how a bank or auditor sees it$/), PAGE_MS)).click();
  // The page starts with much more than the answer
  show(await waitFor(element(".verdict"), STELLAR_MS));
}

/** The buyer's quotes, open to it, and what an attempt needs of them. */
async function targetOf(id: number, keys: CompanyKeys, wallet: Target["wallet"]): Promise<Target | null> {
  const [rfq, bids, approved] = await Promise.all([reader.rfq(id), reader.bids(id), reader.approvedSuppliers()]);
  const opened = await openBids(network, rfq, bids, approved, keys.encryptionSeed);
  const [lowest, other] = opened
    .flatMap(({ supplier, standing, secret }) => (standing === "valid" && secret ? [{ supplier, price: secret.price }] : []))
    .toSorted((a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : 0));
  if (!lowest) return null;
  return { keys, wallet, lowest, higher: other && other.price > lowest.price ? other.supplier : null };
}

/** Tries to cheat on the tour's own RFQ. False when the contract would let it through. */
export async function cheat(which: Cheat, hands: Hands, run: Run, id: number): Promise<boolean> {
  hands.say(`Running ${testName(which).toLowerCase()}`);
  let target: Target | null = null;
  if (which !== "early") {
    const buyer = buyerOf(run);
    await signIn(hands, buyer);
    const { wallet } = await openBalance(hands, buyer);
    const keys = hands.session();
    if (keys) target = await targetOf(id, keys, wallet);
  }
  const answer = await attempt(which, id, target);
  // Blocked for another reason says nothing about this one
  if (answer !== null && answer !== REFUSALS[which].code) throw new Error(`${which}: the contract answered ${String(answer)}`);
  return answer !== null;
}

/** Does a step on the real pages, with their own fields and buttons. */
export async function perform(step: Exclude<Step, "wait">, hands: Hands, run: Run, facts: Fact[]): Promise<void> {
  if (step === "create") {
    await create(hands, run);
    return;
  }
  if (!run.rfq) throw new Stuck();
  const { id } = run.rfq;
  const path = `/rfqs/${String(id)}`;
  if (step === "quote") await quote(hands, run, path, facts);
  if (step === "award") await decide(hands, run, path, /^Award RFQ$/, /You are paying/, "Proving that the lowest price won");
  if (step === "pay") await decide(hands, run, path, /^Pay .* USDC$/, /(was|is) paid\./, "Paying from the private balance");
  if (step === "audit") await audit(hands, run, id);
  if (step === "deposits") await deposits(hands, run, path, facts);
}
