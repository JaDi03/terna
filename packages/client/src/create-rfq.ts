import { Address, rpc } from "@stellar/stellar-sdk";
import { sealCeiling } from "./ceiling.ts";
import { outcomeOf, signCall } from "./contract-call.ts";
import { closingRound } from "./drand.ts";
import { Client } from "./generated/terna-rfq.ts";
import { toHex } from "./hex.ts";
import { companyId, type CompanyKeys } from "./keys.ts";
import type { Network } from "./network.ts";
import { askTwo, WitnessError } from "./nodes.ts";
import { RfqReader } from "./rfq.ts";
import { connect } from "./rpc-server.ts";
import { sealRequest, type RequestDocument } from "./request-document.ts";
import { encryptionKeyOf } from "./sealed-box.ts";
import type { SupplierContact, TernaServer } from "./server.ts";

/** How far back to look for an RFQ whose confirmation never arrived. */
const RECENT = 10;

export type CreateStage = "sealing" | "opening-account" | "signing" | "sending" | "confirming";

export type CreateProblem = "closes-too-soon" | "supplier-removed" | "refused" | "unconfirmed";

export class CreateError extends Error {
  readonly problem: CreateProblem;

  constructor(problem: CreateProblem) {
    super(`create: ${problem}`);
    this.problem = problem;
  }
}

export interface NewRfq {
  document: RequestDocument;
  suppliers: SupplierContact[];
  closesAt: Date;
  bond: bigint;
  /** The most the buyer accepts to pay, or null for no maximum. */
  ceiling: bigint | null;
}

export interface CreatedRfq {
  id: number;
  /** Null when the RFQ was found on chain after the sender lost track of it. */
  transaction: string | null;
}

/** What an identity signs so the contract accepts a throwaway account as its own. */
export function bindMessage(contract: string, account: string): Uint8Array<ArrayBuffer> {
  const parts = [
    new TextEncoder().encode("terna-rfq/bind/v1"),
    Address.fromString(contract).toScVal().toXdr(),
    Address.fromString(account).toScVal().toXdr(),
  ];
  const message = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) {
    message.set(part, at);
    at += part.length;
  }
  return message;
}

export class RfqCreator {
  readonly #network: Network;
  readonly #server: TernaServer;
  readonly #rpc: rpc.Server;
  readonly #client: Client;
  readonly #reader: RfqReader;
  /** Request hash of the RFQs sent whose end nobody could tell, by what they ask for. */
  readonly #unconfirmed = new Map<string, string>();

  constructor(network: Network, server: TernaServer, reader = new RfqReader(network)) {
    this.#network = network;
    this.#server = server;
    this.#reader = reader;
    this.#rpc = connect(network);
    this.#client = new Client({
      contractId: network.rfqContract,
      networkPassphrase: network.passphrase,
      rpcUrl: network.rpcUrl,
      server: this.#rpc,
    });
  }

  /** Creates the RFQ. Asked again after an unconfirmed try, it looks for that one before making another. */
  async create(keys: CompanyKeys, rfq: NewRfq, onStage: (stage: CreateStage) => void): Promise<CreatedRfq> {
    const buyer = companyId(keys);
    const asked = JSON.stringify([buyer, rfq.document, rfq.suppliers.map(({ identity }) => identity), rfq.bond.toString(), rfq.ceiling?.toString()]);
    const earlier = this.#unconfirmed.get(asked);
    if (earlier !== undefined) {
      onStage("confirming");
      const id = await this.#look(earlier, buyer);
      this.#unconfirmed.delete(asked);
      if (id !== null) return { id, transaction: null };
    }

    onStage("sealing");
    await this.#checkNames(rfq.suppliers);
    const buyerKey = await encryptionKeyOf(keys.encryptionSeed);
    const readers = [buyerKey, this.#network.auditorEncryptionKey, ...rfq.suppliers.map((supplier) => supplier.encryptionKey)];
    const request = await sealRequest(rfq.document, readers);

    const contract = this.#network.rfqContract;
    const auditorKey = this.#network.auditorEncryptionKey;
    const ceiling =
      rfq.ceiling === null
        ? undefined
        : await sealCeiling(rfq.ceiling, [buyerKey, auditorKey], contract, request.hash, closingRound(rfq.closesAt), keys.encryptionSeed);
    await this.#server.saveRequest(request.hash, request.body);

    onStage("opening-account");
    const account = await keys.throwawayAccount("buy", request.hash);
    await this.#server.openAccount(keys, account);

    onStage("signing");
    const bytes = (hex: string) => Buffer.from(hex, "hex");
    const call = await this.#client.create_rfq({
      buyer_acct: account.publicKey(),
      buyer_identity: Buffer.from(keys.identity.rawPublicKey()),
      bind_sig: Buffer.from(keys.identity.sign(bindMessage(this.#network.rfqContract, account.publicKey()))),
      buyer_enc_pk: bytes(buyerKey),
      request_hash: bytes(request.hash),
      invited: rfq.suppliers.map((supplier) => bytes(supplier.identity)),
      close_ts: BigInt(Math.floor(rfq.closesAt.getTime() / 1000)),
      bond: rfq.bond,
      ceiling: ceiling && { commitment: ceiling.commitment, envelope: Buffer.from(ceiling.envelope) },
    });
    if (call.result.isErr()) {
      const { message } = call.result.unwrapErr();
      if (message === "CloseTooSoon") throw new CreateError("closes-too-soon");
      throw new CreateError(message === "NotListed" ? "supplier-removed" : "refused");
    }
    const operation = call.built?.operations[0];
    if (operation?.type !== "invokeHostFunction") throw new Error("not a contract call");
    const { sequence } = await this.#rpc.getLatestLedger();
    const { passphrase } = this.#network;
    const signed = await signCall(operation.func, call.simulationData.result.auth, account, sequence, passphrase);

    onStage("sending");
    const sent = await this.#server.relay(signed.func.toXdr("base64"), signed.auth);
    if (sent.status === "refused") throw new CreateError("refused");

    onStage("confirming");
    this.#unconfirmed.set(asked, request.hash);
    const hash = sent.status === "sent" ? sent.hash : null;
    const outcome = await outcomeOf(this.#network, signed, hash);
    let id = outcome.status === "confirmed" ? Number(outcome.value) : null;
    if (outcome.status === "expired" || outcome.status === "unknown") id = await this.#look(request.hash, buyer);
    if (id === null && outcome.status === "unknown") throw new CreateError("unconfirmed");
    this.#unconfirmed.delete(asked);
    if (id === null) throw new CreateError("refused");
    return { id, transaction: outcome.status === "confirmed" ? hash : null };
  }

  /** The buyer chose by name, so two nodes have to give each supplier the same one. */
  async #checkNames(suppliers: SupplierContact[]): Promise<void> {
    const ids = suppliers.map(({ identity }) => identity);
    const given = await askTwo(this.#reader.nodes, (node) => node.supplierNames(ids));
    if (given.some((names) => suppliers.some(({ identity, name }) => names.get(identity) !== name))) throw new WitnessError();
  }

  /** The RFQ of a request sent before, or null when the chain does not have it. */
  #look(requestHash: string, buyer: string): Promise<number | null> {
    return this.#find(requestHash, buyer).catch(() => {
      throw new CreateError("unconfirmed");
    });
  }

  async #find(requestHash: string, buyer: string): Promise<number | null> {
    const total = Number((await this.#client.get_rfq_count()).result);
    for (let id = total; id > Math.max(0, total - RECENT); id--) {
      const rfq = (await this.#client.get_rfq({ rfq_id: BigInt(id) })).result.unwrap();
      // Anyone can copy the hash of a request, but not sign as its buyer
      if (toHex(rfq.request_hash) === requestHash && toHex(rfq.buyer_identity) === buyer) return id;
    }
    return null;
  }
}
