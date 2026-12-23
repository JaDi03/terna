import { auditorEncryptionSeed } from "./auditor-key.ts";
import type { Network } from "./network.ts";
import { openBids } from "./open-bids.ts";
import type { RfqReader } from "./rfq.ts";

/** The valid prices of one closed RFQ. */
export interface PricedRfq {
  id: number;
  closesAt: Date;
  winner: string | null;
  bids: { supplier: string; price: bigint }[];
}

/**
 * `same-price`: equal to the last decimal in one RFQ. `same-gap`: always the same distance apart.
 * `always-loses`: the second supplier bids only to lose to the first. `rotation`: the same group takes turns.
 */
export type AlertKind = "same-price" | "same-gap" | "always-loses" | "rotation";

export interface CollusionAlert {
  kind: AlertKind;
  suppliers: string[];
  rfqs: number[];
}

/** Fewer RFQs than these are a coincidence, not a pattern. */
const PATTERN_RFQS = 3;
/** Two gaps are the same when they differ by less than one part in this many. */
const GAP_PRECISION = 1000n;

/** Patterns worth a look among RFQs. They are reasons to ask, not proof. */
export function findCollusion(rfqs: PricedRfq[]): CollusionAlert[] {
  const ordered = rfqs.toSorted((a, b) => a.closesAt.getTime() - b.closesAt.getTime() || a.id - b.id);
  const alerts: CollusionAlert[] = [];
  const meetings = new Map<string, { suppliers: [string, string]; at: { rfq: PricedRfq; prices: [bigint, bigint] }[] }>();
  const groups = new Map<string, PricedRfq[]>();

  for (const rfq of ordered) {
    const bids = rfq.bids.toSorted((a, b) => (a.supplier < b.supplier ? -1 : 1));
    for (const price of new Set(bids.map((bid) => bid.price))) {
      const same = bids.filter((bid) => bid.price === price).map(({ supplier }) => supplier);
      if (same.length > 1) alerts.push({ kind: "same-price", suppliers: same, rfqs: [rfq.id] });
    }
    for (const [i, first] of bids.entries()) {
      for (const second of bids.slice(i + 1)) {
        const key = `${first.supplier}/${second.supplier}`;
        const pair = meetings.get(key) ?? { suppliers: [first.supplier, second.supplier], at: [] };
        pair.at.push({ rfq, prices: [first.price, second.price] });
        meetings.set(key, pair);
      }
    }
    if (bids.length > 1 && rfq.winner) {
      const key = bids.map(({ supplier }) => supplier).join("/");
      groups.set(key, [...(groups.get(key) ?? []), rfq]);
    }
  }

  for (const { suppliers, at } of meetings.values()) {
    if (at.length < PATTERN_RFQS) continue;
    const ids = at.map(({ rfq }) => rfq.id);
    const [base] = at;
    const sameGap = at.every(({ prices: [a, b] }) => {
      const [c, d] = base?.prices ?? [a, b];
      const [left, right] = [a * d, b * c];
      return a !== b && (left > right ? left - right : right - left) * GAP_PRECISION < right;
    });
    if (sameGap) alerts.push({ kind: "same-gap", suppliers, rfqs: ids });
    const [a, b] = suppliers;
    for (const [winner, loser] of [[a, b], [b, a]] as const) {
      if (at.every(({ rfq }) => rfq.winner === winner)) alerts.push({ kind: "always-loses", suppliers: [winner, loser], rfqs: ids });
    }
  }
  for (const group of groups.values()) {
    const winners = group.map(({ winner }) => winner);
    if (group.length >= PATTERN_RFQS && winners.every((winner, i) => i === 0 || winner !== winners[i - 1])) {
      alerts.push({ kind: "rotation", suppliers: [...new Set(winners.flatMap((winner) => winner ?? []))], rfqs: group.map(({ id }) => id) });
    }
  }
  return alerts;
}

/** Opens the bids of the latest RFQs; those still sealed are left out. */
export async function readPrices(network: Network, reader: Pick<RfqReader, "latest" | "bids">, viewKey: string, limit: number): Promise<PricedRfq[]> {
  const [{ rfqs }, seed] = await Promise.all([reader.latest(limit), auditorEncryptionSeed(viewKey)]);
  const opened = rfqs.filter(({ drandSignature, bidCount }) => drandSignature !== null && bidCount > 0);
  return Promise.all(
    opened.map(async (rfq) => {
      const bids = await reader.bids(rfq.id);
      const all = await openBids(network, rfq, bids, bids.map(({ supplier }) => supplier), seed);
      const valid = all.flatMap(({ supplier, standing, secret }) => (standing === "valid" && secret ? [{ supplier, price: secret.price }] : []));
      return { id: rfq.id, closesAt: rfq.closesAt, winner: rfq.winner, bids: valid };
    }),
  );
}
