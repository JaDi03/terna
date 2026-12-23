import type { rpc } from "@stellar/stellar-sdk";
import type { Store } from "./store.ts";

const ROUND_MS = 60_000;
const PAGE = 1000;
/** The RPC drops its oldest ledgers while it is being read. */
const OLDEST_MARGIN = 10;

export type EventSource = Pick<rpc.Server, "getHealth" | "getLedgers" | "getEvents">;

const ledgerOf = (cursor: string) => Number(BigInt(cursor.split("-")[0] ?? 0) >> 32n);

/** Copies what the contract says before the public RPC forgets it, about 7 days later. */
export class EventArchive {
  readonly #contract: string;
  readonly #store: Store;
  readonly #chain: EventSource;

  constructor(contract: string, store: Store, chain: EventSource) {
    this.#contract = contract;
    this.#store = store;
    this.#chain = chain;
  }

  /** Copies what is new every minute until the process ends. */
  async run(): Promise<never> {
    for (;;) {
      await this.copy().catch((error: unknown) => {
        console.error("event archive:", error instanceof Error ? error.message : "unknown error");
      });
      await new Promise((resolve) => setTimeout(resolve, ROUND_MS));
    }
  }

  async copy(): Promise<void> {
    const filters: rpc.Api.EventFilter[] = [{ type: "contract", contractIds: [this.#contract] }];
    const { oldestLedger } = await this.#chain.getHealth();
    const saved = this.#store.archive(this.#contract);
    let cursor = saved?.cursor;
    let since = saved?.since ?? "";
    let startLedger = 0;
    if (cursor === undefined || ledgerOf(cursor) < oldestLedger) {
      if (cursor !== undefined) console.error("event archive: the network forgot events before they were copied");
      cursor = undefined;
      startLedger = oldestLedger + OLDEST_MARGIN;
      since = await this.#closeTime(startLedger);
    }
    for (;;) {
      const page = await this.#chain.getEvents(cursor === undefined ? { startLedger, filters, limit: PAGE } : { cursor, filters, limit: PAGE });
      const reached = ledgerOf(page.cursor);
      // A full page can stop in the middle of a ledger
      const full = page.events.length === PAGE;
      this.#store.saveEvents(this.#contract, { since, until: full ? reached - 1 : reached, cursor: page.cursor }, page.events.map(toEntry));
      if ((!full && reached >= page.latestLedger) || page.cursor === cursor) return;
      cursor = page.cursor;
    }
  }

  async #closeTime(ledger: number): Promise<string> {
    const { ledgers } = await this.#chain.getLedgers({ startLedger: ledger, pagination: { limit: 1 } });
    const closed = Number(ledgers[0]?.ledgerCloseTime);
    if (!closed) throw new Error("the network gave no ledger");
    return new Date(closed * 1000).toISOString();
  }
}

const toEntry = ({ id, ledger, ledgerClosedAt, txHash, topic, value }: rpc.Api.EventResponse) => ({
  id,
  ledger,
  closedAt: ledgerClosedAt,
  transaction: txHash,
  topics: topic.map((part) => part.toXdr("base64")),
  value: value.toXdr("base64"),
});
