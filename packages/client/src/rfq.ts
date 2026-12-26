import { Buffer } from "buffer";
import { Client, type Bid, type Rfq } from "./generated/terna-rfq.ts";
import type { SealedCeiling } from "./ceiling.ts";
import { fromHex, toHex } from "./hex.ts";
import type { Network } from "./network.ts";
import { inOrder, nodesOf } from "./nodes.ts";
import { connect } from "./rpc-server.ts";

/** Where an RFQ stands for a person reading it; the contract status alone does not say if time is up. */
export type Phase = "open" | "opening" | "closed" | "awarded" | "paid" | "void" | "cancelled";

export interface RfqView {
  id: number;
  phase: Phase;
  closesAt: Date;
  drandRound: bigint;
  drandSignature: string | null;
  bond: bigint;
  hasCeiling: boolean;
  buyer: string;
  buyerEncryptionKey: string;
  invited: string[];
  winner: string | null;
  requestHash: string;
  bidCount: number;
}

export interface BidView {
  supplier: string;
  commitment: string;
  envelope: Uint8Array<ArrayBuffer>;
  bond: Bid["bond_state"]["tag"];
}

export function phaseOf(status: Rfq["status"]["tag"], closesAt: Date, now: Date): Phase {
  switch (status) {
    case "Open":
      return now < closesAt ? "open" : "opening";
    case "Closed":
      return "closed";
    case "Awarded":
      return "awarded";
    case "Paid":
      return "paid";
    case "Void":
      return "void";
    case "Cancelled":
      return "cancelled";
  }
}

export function toRfqView(id: number, rfq: Rfq, now: Date): RfqView {
  const closesAt = new Date(Number(rfq.close_ts) * 1000);
  return {
    id,
    phase: phaseOf(rfq.status.tag, closesAt, now),
    closesAt,
    drandRound: rfq.close_round,
    drandSignature: rfq.drand_sig ? toHex(rfq.drand_sig) : null,
    bond: rfq.bond,
    hasCeiling: rfq.has_ceiling,
    buyer: toHex(rfq.buyer_identity),
    buyerEncryptionKey: toHex(rfq.buyer_enc_pk),
    invited: rfq.invited.map(toHex),
    winner: rfq.winner ? toHex(rfq.winner) : null,
    requestHash: toHex(rfq.request_hash),
    bidCount: rfq.bid_count,
  };
}

/** Names asked for at the same time, so a long supplier list does not flood the node. */
const AT_ONCE = 10;

/** Everything anyone can read about Terna's RFQs, with no key and no account. */
export class RfqReader {
  readonly network: Network;
  readonly #nodes: RfqReader[];
  readonly #client: Client;

  constructor(network: Network) {
    this.network = network;
    this.#nodes = network.witnessUrls.length > 0 ? nodesOf(network).map((node) => new RfqReader(node)) : [this];
    this.#client = new Client({
      contractId: network.rfqContract,
      networkPassphrase: network.passphrase,
      rpcUrl: network.rpcUrl,
      server: connect(network),
    });
  }

  /** The same contract as each node alone tells it, for what two of them have to agree on. */
  get nodes(): RfqReader[] {
    return inOrder(this.#nodes, ({ network }) => network.rpcUrl);
  }

  async rfq(id: number): Promise<RfqView> {
    const { result } = await this.#client.get_rfq({ rfq_id: BigInt(id) });
    return toRfqView(id, result.unwrap(), new Date());
  }

  async bids(id: number): Promise<BidView[]> {
    const { result } = await this.#client.get_bids({ rfq_id: BigInt(id) });
    return result.unwrap().map(([supplier, bid]) => ({
      supplier: toHex(supplier),
      commitment: `0x${bid.c_pay.toString(16).padStart(64, "0")}`,
      envelope: Uint8Array.from(bid.envelope),
      bond: bid.bond_state.tag,
    }));
  }

  /** The sealed maximum of the buyer, or null when it set none. */
  async ceiling(id: number): Promise<SealedCeiling | null> {
    const { result } = await this.#client.get_ceiling({ rfq_id: BigInt(id) });
    return result ? { commitment: result.commitment, envelope: Uint8Array.from(result.envelope) } : null;
  }

  /** The name the operator approved a company with, kept after it is removed. */
  async supplierName(id: string): Promise<string | null> {
    return (await this.#client.get_supplier({ identity: Buffer.from(fromHex(id)) })).result?.name ?? null;
  }

  /** The approved name of each company, by its ID. One without a name is left out. */
  async supplierNames(ids: string[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    for (let from = 0; from < ids.length; from += AT_ONCE) {
      const some = ids.slice(from, from + AT_ONCE);
      const found = await Promise.all(some.map((id) => this.supplierName(id)));
      found.forEach((name, i) => {
        const id = some[i];
        if (name !== null && id !== undefined) names.set(id, name);
      });
    }
    return names;
  }

  /** The hashes the auditor anchored last, or null. */
  async anchored(id: number): Promise<{ seq: number; reportHash: string; recordHash: string } | null> {
    const { result } = await this.#client.get_audit({ rfq_id: BigInt(id) });
    return result ? { seq: result.seq, reportHash: toHex(result.report_hash), recordHash: toHex(result.record_hash) } : null;
  }

  async count(): Promise<number> {
    return Number((await this.#client.get_rfq_count()).result);
  }

  /** Companies the operator has approved and not removed. */
  async approvedSuppliers(): Promise<string[]> {
    return (await this.#client.get_suppliers()).result.map(toHex);
  }

  /** The newest RFQs first; `limit` bounds the calls one page load makes. */
  async latest(limit: number): Promise<{ total: number; rfqs: RfqView[] }> {
    const total = await this.count();
    const ids = Array.from({ length: Math.min(total, limit) }, (_, i) => total - i);
    return { total, rfqs: await Promise.all(ids.map((id) => this.rfq(id))) };
  }
}
