import { rpc, type xdr } from "@stellar/stellar-sdk";
import type { Network } from "./network.ts";
import { connect } from "./rpc-server.ts";

/** Ledgers take 5 seconds or more; counting them as 4 starts a search early enough. */
const SHORTEST_LEDGER_MS = 4000;
/** The RPC drops its oldest ledgers while it is being read. */
const OLDEST_MARGIN = 10;

const ledgerOf = (cursor: string) => Number(BigInt(cursor.split("-")[0] ?? 0) >> 32n);

type Event = rpc.Api.EventResponse;

/** Up to `most` events with one of `topics` since `since`, oldest first. The RPC remembers about 7 days. */
export async function eventsSince(
  network: Pick<Network, "rpcUrl">,
  contract: string,
  topics: xdr.ScVal[][],
  since: Date,
  most: number,
  now = Date.now(),
): Promise<Event[]> {
  const server = connect(network);
  const encoded = topics.map((topic) => topic.map((part) => part.toXdr("base64")));
  const filters: rpc.Api.EventFilter[] = [{ type: "contract", contractIds: [contract], topics: encoded }];
  const { oldestLedger, latestLedger } = await server.getHealth();
  const back = Math.ceil(Math.max(now - since.getTime(), 0) / SHORTEST_LEDGER_MS);
  let page = await server.getEvents({
    startLedger: Math.max(oldestLedger + OLDEST_MARGIN, latestLedger - back),
    filters,
    limit: most,
  });
  const events = [...page.events];
  // Each answer covers some ledgers; the cursor says how far it got
  while (events.length < most && ledgerOf(page.cursor) < page.latestLedger) {
    const next = await server.getEvents({ cursor: page.cursor, filters, limit: most });
    if (next.events.length === 0 && next.cursor === page.cursor) throw new Error("the network stopped answering");
    events.push(...next.events);
    page = next;
  }
  return events.slice(0, most);
}

/** The first event with one of `topics` since `since`, or null. */
export async function firstEvent(
  network: Pick<Network, "rpcUrl">,
  contract: string,
  topics: xdr.ScVal[][],
  since: Date,
): Promise<Event | null> {
  return (await eventsSince(network, contract, topics, since, 1))[0] ?? null;
}

/** Whether the RPC still has everything since `since`. Only then does finding nothing mean it did not happen. */
export async function remembersSince(network: Pick<Network, "rpcUrl">, since: Date): Promise<boolean> {
  const server = connect(network);
  const { oldestLedger } = await server.getHealth();
  const { ledgers } = await server.getLedgers({ startLedger: oldestLedger + OLDEST_MARGIN, pagination: { limit: 1 } });
  const closed = ledgers[0]?.ledgerCloseTime;
  return closed !== undefined && Number(closed) * 1000 <= since.getTime();
}

const PAGE = 1000;

/** Everything `contracts` said in one ledger, in order. */
export async function eventsOfLedger(network: Pick<Network, "rpcUrl">, contracts: string[], ledger: number): Promise<Event[]> {
  const server = connect(network);
  const filters: rpc.Api.EventFilter[] = [{ type: "contract", contractIds: contracts }];
  const { events } = await server.getEvents({ startLedger: ledger, endLedger: ledger + 1, filters, limit: PAGE });
  if (events.length === PAGE) throw new Error("too many events in one ledger");
  return events;
}
