import {
  askOne,
  auditFromChain,
  openRequest,
  readCeiling,
  readPrices,
  type AuditAnswer,
  type AuditFiles,
  type AuditSigner,
  type FullAudit,
  type Network,
  type PricedRfq,
  type RequestDocument,
  type RfqReader,
  type RfqView,
  type SigningKeys,
  type Stray,
} from "@terna/client";
import { isDemoRfq, type DemoSet } from "./companies.ts";

/** RFQs of anyone it looks through to find the demo's. */
const LOOK_BACK = 50;

type Reader = Pick<RfqReader, "network" | "nodes" | "count" | "rfq" | "bids" | "ceiling" | "latest">;
type Signer = Pick<AuditSigner, "rule" | "anchor" | "confirmStray">;

/**
 * The auditor of the demo. It answers null about any RFQ that is not between demo companies, and it never
 * gives what the demo's own buyer cannot open: an RFQ of the demo can name what someone else sealed.
 */
export class DemoDesk {
  readonly #network: Network;
  readonly #reader: Reader;
  readonly #set: DemoSet;
  readonly #keys: SigningKeys;
  readonly #signer: Signer;
  readonly #audit: typeof auditFromChain;

  constructor(reader: Reader, set: DemoSet, keys: SigningKeys, signer: Signer, audit = auditFromChain) {
    this.#network = reader.network;
    this.#reader = reader;
    this.#set = set;
    this.#keys = keys;
    this.#signer = signer;
    this.#audit = audit;
  }

  async latest(): Promise<{ total: number; rfqs: RfqView[] }> {
    const rfqs = (await this.#reader.latest(LOOK_BACK)).rfqs.filter((rfq) => isDemoRfq(this.#set, rfq));
    return { total: rfqs.length, rfqs };
  }

  async audit(id: number): Promise<FullAudit | null> {
    if (!(await this.#own(id))) return null;
    const audit = await askOne(this.#reader.nodes, (node) => this.#audit(node.network, node, this.#keys.viewKey, id));
    if (!audit.ceiling) return audit;
    const seen = await readCeiling(this.#network, this.#reader, audit.rfq, this.#set.buyer.encryptionSeed).catch(() => null);
    return seen ? audit : null;
  }

  /** What was bought, from the sealed `body` the browser got from its own Terna server. */
  async request(id: number, body: Uint8Array<ArrayBuffer>): Promise<RequestDocument | null> {
    const rfq = await this.#own(id);
    return rfq && openRequest(body, rfq.requestHash, this.#set.buyer.encryptionSeed).catch(() => null);
  }

  prices(): Promise<PricedRfq[]> {
    const own = { latest: () => this.latest(), bids: (id: number) => this.#reader.bids(id) };
    return readPrices(this.#network, own, this.#keys.viewKey, LOOK_BACK);
  }

  async rule(id: number, supplier: string, upheld: boolean): Promise<AuditAnswer | null> {
    return (await this.#own(id)) && this.#signer.rule(this.#keys, id, supplier, upheld);
  }

  async anchor(id: number, seen: Pick<AuditFiles, "reportHash" | "recordHash">): Promise<AuditAnswer | null> {
    return (await this.#own(id)) && this.#signer.anchor(this.#keys, id, seen);
  }

  async confirmStray(id: number, supplier: string, stray: Stray): Promise<boolean | null> {
    const rfq = await this.#own(id);
    return rfq?.invited.includes(supplier) ? this.#signer.confirmStray(this.#keys, id, supplier, stray) : null;
  }

  async #own(id: number): Promise<RfqView | null> {
    if (id < 1 || id > (await this.#reader.count())) return null;
    const rfq = await this.#reader.rfq(id);
    return isDemoRfq(this.#set, rfq) ? rfq : null;
  }
}
