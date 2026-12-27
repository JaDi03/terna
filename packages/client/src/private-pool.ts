import { Address, Asset, Keypair, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import type { CallResult, CallStage, ContractCaller } from "./contract-call.ts";
import type { CompanyKeys } from "./keys.ts";
import type { Network } from "./network.ts";
import { askTwo, nodesOf } from "./nodes.ts";
import { connect } from "./rpc-server.ts";
import type { TernaServer } from "./server.ts";

/** Arguments of the pool's `transact`, as base64 XDR. */
export interface PoolProof {
  proof: string;
  extData: string;
}

/** `spent` tells later whether the pool took this very proof, and not another one that spends the same notes. */
export interface SpendingProof extends PoolProof {
  spent: () => Promise<boolean>;
}

export interface JoinProof extends SpendingProof {
  /** The notes it turns into one. */
  notes: string[];
}

export type PoolProblem = "in-use" | "not-enough" | "too-many-notes" | "maybe-paid" | "refused" | "unconfirmed";

export class PoolError extends Error {
  readonly problem: PoolProblem;

  constructor(problem: PoolProblem) {
    super(`pool: ${problem}`);
    this.problem = problem;
  }
}

/** A note agreed beforehand: who can spend it, for how much, under which commitment. */
export interface Payment {
  amount: bigint;
  noteKey: bigint;
  blinding: bigint;
}

export interface Note {
  id: string;
  amount: bigint;
  spent: boolean;
  pending: boolean;
}

/** What the pool's circuit takes in one proof. */
const MAX_NOTES = 2;

const largestFirst = (notes: Note[]) =>
  notes
    .filter((note) => !note.spent && !note.pending && note.amount > 0n)
    .sort((a, b) => (a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : 0));

/** The largest notes that together reach `amount`, as few as possible. */
function reaching(notes: Note[], amount: bigint): Note[] {
  const picked: Note[] = [];
  let total = 0n;
  for (const note of largestFirst(notes)) {
    if (total >= amount) break;
    picked.push(note);
    total += note.amount;
  }
  if (total < amount) throw new PoolError("not-enough");
  return picked;
}

/**
 * The notes one proof spends to cover `amount`: the smallest that is enough, with the largest other one so
 * that fewer are left, or the two largest.
 */
export function notesToSpend(notes: Note[], amount: bigint): Note[] {
  const single = largestFirst(notes).findLast((note) => note.amount >= amount);
  if (single) return [single, ...largestFirst(notes).filter((note) => note !== single)].slice(0, MAX_NOTES);
  const picked = reaching(notes, amount);
  if (picked.length > MAX_NOTES) throw new PoolError("too-many-notes");
  return picked;
}

const firstOf = (picked: Note[]) => (picked.length > MAX_NOTES ? picked.slice(0, MAX_NOTES) : null);

/** Two notes to turn into one so that `amount` ends up within one proof, or null when it already is. */
export const notesToJoin = (notes: Note[], amount: bigint): Note[] | null => firstOf(reaching(notes, amount));

/**
 * Two notes to turn into one while the balance takes more than one proof, or null. Those below `smallest` stay
 * as they are: anyone who was paid by a company can send it many, and each join uses up its daily limits.
 */
export const notesToTidy = (notes: Note[], smallest: bigint): Note[] | null =>
  firstOf(largestFirst(notes).filter(({ amount }) => amount >= smallest));

/** A company's private balance. Its keys and proofs stay on the device. */
export interface PoolWallet {
  noteKey: bigint;
  noteEncryptionKey: Uint8Array<ArrayBuffer>;
  balance(): Promise<bigint>;
  /** Runs one movement of this balance at a time: two at once could spend the same notes. */
  alone<T>(move: () => Promise<T>): Promise<T>;
  /** Adds `amount` as a new note. It spends none: the account that deposits is public, and a spent note would tie it to others. */
  proveDeposit(amount: bigint): Promise<PoolProof>;
  /**
   * Takes `amount` out of the private balance, to `recipient` and nobody else. With `tag`, that note is the
   * second one it creates: the contract reads whose deposit it is there.
   */
  proveSpend(recipient: string, amount: bigint, tag?: Payment): Promise<SpendingProof>;
  /** The company's notes, read again from the pool, spent ones included. */
  notes(): Promise<Note[]>;
  /**
   * Creates the note of `payment`, the first one of the proof, where the contract checks it; `noticeKey` is who gets the encrypted notice of it. Null when it
   * was already paid. Two proofs for one payment spend the same money, so only one can go through.
   */
  provePayment(payment: Payment, noticeKey: Uint8Array): Promise<PoolProof | null>;
  /** Whether this company already paid `payment`, whoever sent the transaction. */
  wasPaid(payment: Payment): Promise<boolean>;
  /** Turns two notes into one when `amount` needs more notes than a proof takes, or null. Without it, the whole balance except its smallest notes. */
  proveJoin(amount?: bigint): Promise<JoinProof | null>;
  /** Adds a note paid to this company, known without its notice. False while the pool does not hold it. */
  addNote(amount: bigint, blinding: bigint): Promise<boolean>;
}

const COMMITMENT_EVENT = "new_commitment_event";
/** The RPC drops its oldest ledgers while it is being read. */
const OLDEST_MARGIN = 10;

/**
 * Whether the pool created the note `commitment` within what the RPC remembers, about 7 days. Two nodes have
 * to say the same: on a wrong answer, money would move twice or not at all.
 */
export async function noteInPool(network: Pick<Network, "rpcUrl" | "witnessUrls" | "poolContract">, commitment: bigint): Promise<boolean> {
  const [one, two] = await askTwo(nodesOf(network), (node) => noteInNode(node, commitment));
  if (one !== two) throw new PoolError("unconfirmed");
  return one;
}

async function noteInNode(network: Pick<Network, "rpcUrl" | "poolContract">, commitment: bigint): Promise<boolean> {
  const server = connect(network);
  const topics = [[xdr.ScVal.scvSymbol(COMMITMENT_EVENT), nativeToScVal(commitment, { type: "u256" })].map((topic) => topic.toXdr("base64"))];
  const filters: rpc.Api.EventFilter[] = [{ type: "contract", contractIds: [network.poolContract], topics }];
  const { oldestLedger } = await server.getHealth();
  let page = await server.getEvents({ startLedger: oldestLedger + OLDEST_MARGIN, filters, limit: 1 });
  // Each answer covers some ledgers; the cursor says how far it got
  while (page.events.length === 0 && ledgerOf(page.cursor) < page.latestLedger) {
    const next = await server.getEvents({ cursor: page.cursor, filters, limit: 1 });
    if (next.events.length === 0 && next.cursor === page.cursor) throw new PoolError("unconfirmed");
    page = next;
  }
  return page.events.length > 0;
}

const ledgerOf = (cursor: string) => Number(BigInt(cursor.split("-")[0] ?? 0) >> 32n);

/** What an earlier proof of a payment spends, and when it was made. */
export interface EarlierProof {
  notes: string[];
  madeAt: number;
}

/** The RPC remembers events for about 7 days; a day less leaves room. */
const EVENTS_LAST_MS = 6 * 24 * 3600 * 1000;

/**
 * The notes to pay `amount` with, for a payment not found in the pool. While an earlier proof can
 * still go through, the same notes, so that only one of the two does.
 */
export function notesToPay(notes: Note[], amount: bigint, earlier: EarlierProof | null, now = Date.now()): Note[] {
  const before = earlier ? notes.filter(({ id }) => earlier.notes.includes(id)) : [];
  if (!earlier || before.length === 0) return notesToSpend(notes, amount);
  if (before.every(({ spent }) => !spent)) return before;
  // A payment that leaves no change is only seen in events: once they are gone, nobody can tell
  const change = before.reduce((sum, note) => sum + note.amount, 0n) - amount;
  if (change === 0n && now - earlier.madeAt > EVENTS_LAST_MS) throw new PoolError("maybe-paid");
  return notesToSpend(notes, amount);
}

/**
 * USDC the account received on Stellar, or null while it cannot receive any. It asks for the entry
 * itself: the RPC client's own balance lookup calls any failure "not found".
 */
export async function usdcBalance(caller: { rpc: Pick<rpc.Server, "getLedgerEntries"> }, network: Network, account: string): Promise<bigint | null> {
  const asset = new Asset(network.usdc.code, network.usdc.issuer).toTrustLineXdrObject();
  const accountId = Keypair.fromPublicKey(account).xdrAccountId();
  const { entries } = await caller.rpc.getLedgerEntries(xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({ accountId, asset })));
  const entry = entries[0]?.val;
  return entry?.type === "trustline" ? entry.value.balance : null;
}

const JOIN_LOOKS = 15;
const JOIN_LOOK_MS = 2000;

/**
 * Joins small notes, one transaction for each two, until one proof can cover `amount`. The pool shows who signs, so each join has an account of its own: not the RFQ's, nor the company's.
 */
export async function joinNotes(
  caller: ContractCaller,
  network: Network,
  server: Pick<TernaServer, "openAccount">,
  keys: CompanyKeys,
  wallet: PoolWallet,
  amount: bigint,
): Promise<void> {
  while (await joinOnce(caller, network, server, keys, wallet, amount));
}

/** One join, or false when none is needed. */
async function joinOnce(
  caller: ContractCaller,
  network: Network,
  server: Pick<TernaServer, "openAccount">,
  keys: CompanyKeys,
  wallet: PoolWallet,
  amount?: bigint,
): Promise<boolean> {
  const join = await wallet.proveJoin(amount);
  if (!join) return false;
  // The same notes always give the same account, so a second try shows nothing new
  const account = await keys.throwawayAccount("join", join.notes.join());
  await server.openAccount(keys, account);
  await transact(caller, network, account, join, () => undefined);
  for (let look = 1; !(await join.spent()); look++) {
    if (look === JOIN_LOOKS) throw new PoolError("unconfirmed");
    await new Promise((resolve) => setTimeout(resolve, JOIN_LOOK_MS));
  }
  return true;
}

/** Joins in one go. The rest wait for the next movement, so they never use up what the server allows in a day. */
const TIDY_JOINS = 3;

/** Joins the notes that are left over, long before a payment needs it: done just before, it would say who is paying. */
export async function tidyNotes(
  caller: ContractCaller,
  network: Network,
  server: Pick<TernaServer, "openAccount">,
  keys: CompanyKeys,
  wallet: PoolWallet,
): Promise<void> {
  for (let joins = 0; joins < TIDY_JOINS; joins++) {
    // A turn for each one: a quote close to its deadline does not wait for them all
    if (!(await wallet.alone(() => joinOnce(caller, network, server, keys, wallet)))) return;
  }
}

/** Moves USDC of the company's own account into its private balance. */
export function depositToPool(
  caller: ContractCaller,
  network: Network,
  account: Keypair,
  wallet: PoolWallet,
  amount: bigint,
  onStage: (stage: "proving" | CallStage) => void,
): Promise<string> {
  onStage("proving");
  return wallet.alone(async () => transact(caller, network, account, await wallet.proveDeposit(amount), onStage));
}

async function transact(...call: Parameters<typeof callPool>): Promise<string> {
  const result = await callPool(...call);
  if (result.status === "confirmed") return result.transaction;
  throw new PoolError(result.status === "refused" ? "refused" : "unconfirmed");
}

/** Sends a proof to the pool, signed by `account`. */
export function callPool(
  caller: ContractCaller,
  network: Network,
  account: Keypair,
  { proof, extData }: PoolProof,
  onStage: (stage: CallStage) => void,
): Promise<CallResult> {
  const args = [
    xdr.ScVal.fromXdr(proof, "base64"),
    xdr.ScVal.fromXdr(extData, "base64"),
    Address.fromString(account.publicKey()).toScVal(),
  ];
  return caller.call(network.poolContract, "transact", args, account, onStage);
}
