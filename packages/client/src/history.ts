import { nativeToScVal, scValToNative, xdr, type rpc } from "@stellar/stellar-sdk";
import { eventsAbout, eventsSince, firstEvent, memoryStart, remembersSince } from "./events.ts";
import { toHex } from "./hex.ts";
import type { Network } from "./network.ts";

/** An event as the network or Terna's copy of it tells it. */
export type PastEvent = Pick<rpc.Api.EventResponse, "id" | "ledger" | "ledgerClosedAt" | "txHash" | "topic" | "value">;

interface Copy {
  /** All of the contract's events are in the copy from here to the ledger `until`. Null while it is empty. */
  since: Date | null;
  until: number | null;
  events: PastEvent[];
}

interface Page {
  contract: string;
  since: string | null;
  until: number | null;
  events: { id: string; ledger: number; closedAt: string; transaction: string; topics: string[]; value: string }[];
}

const NO_COPY: Copy = { since: null, until: null, events: [] };
/** What the server sends at most in one answer. */
const COPY_PAGE = 500;
const ANSWER_MS = 20_000;

/** What Terna's server copied of the events of `contract` whose second topic is `about`. */
async function readCopy(archiveUrl: string, contract: string, about: xdr.ScVal): Promise<Copy> {
  const events: PastEvent[] = [];
  const key = about.toXdr("base64");
  for (let after = ""; ; ) {
    const query = new URLSearchParams({ contract, about: key, ...(after && { after }) });
    const response = await fetch(`${archiveUrl}/api/events?${query.toString()}`, { signal: AbortSignal.timeout(ANSWER_MS) });
    // That server copies another contract
    if (response.status === 404) return NO_COPY;
    if (!response.ok) throw new Error("the copy of the events did not answer");
    const page = (await response.json()) as Page;
    if (page.contract !== contract) return NO_COPY;
    for (const { id, ledger, closedAt, transaction, topics, value } of page.events) {
      if (topics[1] !== key) continue;
      const topic = topics.map((part) => xdr.ScVal.fromXdr(part, "base64"));
      events.push({ id, ledger, ledgerClosedAt: closedAt, txHash: transaction, topic, value: xdr.ScVal.fromXdr(value, "base64") });
    }
    const last = page.events.at(-1)?.id;
    if (page.events.length < COPY_PAGE || last === undefined) {
      return { since: page.since === null ? null : new Date(page.since), until: page.until, events };
    }
    after = last;
  }
}

const nameOf = ({ topic }: PastEvent) => String(topic[0] && scValToNative(topic[0]));
const oldestFirst = (events: PastEvent[]): PastEvent[] =>
  [...new Map(events.map((event) => [event.id, event])).values()].sort((a, b) => (a.id < b.id ? -1 : 1));

/** Whether nothing is missing from `since` to `start`, where the network's own memory goes on. */
const reaches = ({ since: from, until }: Copy, since: Date, start: number): boolean =>
  from !== null && until !== null && from <= since && until >= start - 1;

/** The copy without what the network should still have: there, only the network is believed. */
async function beforeMemory(network: Pick<Network, "rpcUrl">, archiveUrl: string, contract: string, about: xdr.ScVal) {
  const copy = await readCopy(archiveUrl, contract, about);
  const start = await memoryStart(network);
  return { copy, start, old: copy.events.filter(({ ledger }) => ledger < start) };
}

/**
 * What the contracts announced. The network is asked first, and Terna's copy only for what the network has
 * forgotten. One of these serves one audit, to know at its end whether it relied on the copy.
 */
export class History {
  readonly network: Pick<Network, "rpcUrl" | "archiveUrl" | "rfqContract" | "poolContract">;
  #copied = false;

  constructor(network: History["network"]) {
    this.network = network;
  }

  /** Whether any answer came from the copy, also that something is not there. */
  get copied(): boolean {
    return this.#copied;
  }

  /** The event `name` about `about` since `since`, for what can only happen once. */
  async once(contract: string, name: string, about: xdr.ScVal, since: Date): Promise<PastEvent | null> {
    const found = await firstEvent(this.network, contract, [[xdr.ScVal.scvSymbol(name), about]], since);
    if (found) return found;
    const { old: past } = await this.#forgotten(contract, about, since);
    const old = past.find((event) => nameOf(event) === name && isSince(event, since));
    if (old) this.#copied = true;
    return old ?? null;
  }

  /** Up to `most` events `names` about `about` since `since`, oldest first. The last one is really the last. */
  async all(contract: string, names: string[], about: xdr.ScVal, since: Date, most: number): Promise<PastEvent[]> {
    const topics = names.map((name) => [xdr.ScVal.scvSymbol(name), about]);
    const recent = await eventsSince(this.network, contract, topics, since, most);
    const { old: past, whole } = await this.#forgotten(contract, about, since);
    // After a gap, what the copy says last may not be what happened last
    if (!whole) return recent;
    const old = past.filter((event) => names.includes(nameOf(event)) && isSince(event, since));
    if (old.length > 0) this.#copied = true;
    return oldestFirst([...old, ...recent]).slice(0, most);
  }

  /** Whether nothing `contract` said about `about` since `since` can be missing. Only then does finding nothing mean it did not happen. */
  async knows(contract: string, about: xdr.ScVal, since: Date): Promise<boolean> {
    const { whole, asked } = await this.#forgotten(contract, about, since);
    if (whole && asked) this.#copied = true;
    return whole;
  }

  /** What the copy has from before the network's memory. `whole`: with it, nothing since `since` is missing. */
  async #forgotten(contract: string, about: xdr.ScVal, since: Date): Promise<{ old: PastEvent[]; whole: boolean; asked: boolean }> {
    const { archiveUrl } = this.network;
    const remembered = await remembersSince(this.network, since);
    if (remembered || archiveUrl === undefined) return { old: [], whole: remembered, asked: false };
    const { copy, start, old } = await beforeMemory(this.network, archiveUrl, contract, about);
    return { old, whole: reaches(copy, since, start), asked: true };
  }
}

const isSince = ({ ledgerClosedAt }: PastEvent, since: Date) => Date.parse(ledgerClosedAt) >= since.getTime();

const STEPS = {
  rfq_created: "created",
  bid_submitted: "quoted",
  rfq_closed: "opened",
  rfq_awarded: "awarded",
  rfq_void: "void",
  rfq_cancelled: "cancelled",
  mark_ruled: "ruled",
  rfq_paid: "paid",
  bond_refunded: "refunded",
  bond_slashed: "slashed",
  audit_anchored: "signed",
} as const;

/** Something the contract announced about an RFQ. */
export interface RfqStep {
  kind: (typeof STEPS)[keyof typeof STEPS];
  /** The supplier it is about, when it is about one. */
  supplier: string | null;
  transaction: string;
  at: Date;
}

/** More events than an RFQ with ten suppliers has. */
const MOST_STEPS = 100;

export interface RfqHistory {
  steps: RfqStep[];
  /** False when some step can be missing, because neither the network nor the copy has it. */
  complete: boolean;
  /** Whether some of them come from Terna's copy, because the network has forgotten them. */
  copied: boolean;
}

function toStep(event: PastEvent): RfqStep[] {
  const kind = STEPS[nameOf(event) as keyof typeof STEPS] as RfqStep["kind"] | undefined;
  const supplier = event.topic[2] ? toHex(scValToNative(event.topic[2]) as Uint8Array) : null;
  return kind ? [{ kind, supplier, transaction: event.txHash, at: new Date(event.ledgerClosedAt) }] : [];
}

/** Everything the contract announced about an RFQ, in order, also what the network has forgotten. */
export async function rfqHistory(network: Pick<Network, "rpcUrl" | "archiveUrl" | "rfqContract">, id: number): Promise<RfqHistory> {
  const { archiveUrl, rfqContract } = network;
  const about = nativeToScVal(BigInt(id), { type: "u64" });
  const recent = await eventsAbout(network, rfqContract, about, MOST_STEPS);
  const steps = recent.flatMap(toStep);
  // Its creation is the first thing said about an RFQ: a network that remembers it remembers the rest
  const remembered = steps.some(({ kind }) => kind === "created");
  if (remembered || archiveUrl === undefined) return { steps, complete: remembered, copied: false };
  const { copy, start, old } = await beforeMemory(network, archiveUrl, rfqContract, about);
  const all = oldestFirst([...old, ...recent]).flatMap(toStep);
  const created = all.find(({ kind }) => kind === "created");
  return { steps: all, complete: created !== undefined && reaches(copy, created.at, start), copied: old.length > 0 };
}
