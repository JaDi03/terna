import { Contract, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { auditorEncryptionSeed } from "./auditor-key.ts";
import { rulingMessage } from "./audit.ts";
import { anchorMessage, auditFromChain, type AuditFiles } from "./audit-report.ts";
import { fromHex, toHex } from "./hex.ts";
import type { Network } from "./network.ts";
import { openBids } from "./open-bids.ts";
import type { RfqReader } from "./rfq.ts";
import { encryptionKeyOf } from "./sealed-box.ts";
import type { TernaServer } from "./server.ts";
import { rulingEnds } from "./settle.ts";
import { findStrays, strayMessage, type Stray } from "./stray.ts";
import { agreedBids, askWitness, WitnessError } from "./witness.ts";

/** What an auditor works with. Without `identity` it can read everything and sign nothing. */
export interface AuditorKeys {
  viewKey: string;
  identity: Keypair | null;
}

export type AuditorKeyProblem = "unreadable" | "other-pool" | "other-auditor";

export class AuditorKeyError extends Error {
  readonly problem: AuditorKeyProblem;

  constructor(problem: AuditorKeyProblem) {
    super(`auditor key: ${problem}`);
    this.problem = problem;
  }
}

/** Accepts only the keys this contract was deployed with. The errors never quote a key. */
export async function auditorKeys(network: Network, viewKey: unknown, signingKey?: unknown): Promise<AuditorKeys> {
  let encryptionKey: string;
  let identity: Keypair | null = null;
  if (typeof viewKey !== "string" || !["string", "undefined"].includes(typeof signingKey)) throw new AuditorKeyError("unreadable");
  try {
    encryptionKey = await encryptionKeyOf(await auditorEncryptionSeed(viewKey));
    if (typeof signingKey === "string") identity = Keypair.fromSecret(signingKey);
  } catch {
    throw new AuditorKeyError("unreadable");
  }
  if (encryptionKey !== network.auditorEncryptionKey) throw new AuditorKeyError("other-pool");
  if (identity && toHex(identity.rawPublicKey()) !== network.auditorIdentity) throw new AuditorKeyError("other-auditor");
  return { viewKey, identity };
}

/** Reads the file `pnpm auditor-keys` writes. */
export async function auditorKeysFromFile(network: Network, text: string): Promise<AuditorKeys> {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    throw new AuditorKeyError("unreadable");
  }
  if (typeof file !== "object" || file === null) throw new AuditorKeyError("unreadable");
  const { viewKey, signingKey } = file as { viewKey?: unknown; signingKey?: unknown };
  return auditorKeys(network, viewKey, signingKey);
}

/** `mismatch`: the chain no longer says what the person saw. `not-waiting`: there is nothing left to sign. */
export type AuditAnswer = { status: "sent"; hash: string } | { status: "mismatch" | "not-waiting" | "refused" | "unknown" };

type Reader = Pick<RfqReader, "rfq" | "bids" | "anchored" | "supplierName" | "approvedSuppliers" | "witnesses">;

/** The keys of an auditor that can also sign. */
export type SigningKeys = AuditorKeys & { identity: Keypair };

/**
 * Signs rulings and reports with the auditor's own key, on the auditor's device. It reads the chain
 * again right before signing, from two nodes that have to agree. Terna's server gets signatures to send, never a key.
 */
export class AuditSigner {
  readonly #network: Network;
  readonly #reader: Reader;
  readonly #server: Pick<TernaServer, "sendAudit" | "saveStray">;
  readonly #audit: typeof auditFromChain;
  readonly #strays: typeof findStrays;

  constructor(network: Network, reader: Reader, server: Pick<TernaServer, "sendAudit" | "saveStray">, audit = auditFromChain, strays = findStrays) {
    this.#network = network;
    this.#reader = reader;
    this.#server = server;
    this.#audit = audit;
    this.#strays = strays;
  }

  /** Rules that the mark on a bid was right (`upheld`) or false. */
  async rule({ viewKey, identity }: SigningKeys, rfqId: number, supplier: string, upheld: boolean, now = new Date()): Promise<AuditAnswer> {
    const [{ rfq, bids }, seed] = await Promise.all([agreedBids(this.#reader, rfqId), auditorEncryptionSeed(viewKey)]);
    const marked = bids.filter((bid) => bid.supplier === supplier && bid.bond === "Invalid");
    if (marked.length === 0 || now >= rulingEnds(rfq)) return { status: "not-waiting" };
    const [opened] = await openBids(this.#network, rfq, marked, [supplier], seed);
    if (!opened || (opened.standing === "invalid") !== upheld) return { status: "mismatch" };
    return this.#send(identity, "rule_mark", rfqId, [
      xdr.ScVal.scvBytes(fromHex(supplier)),
      xdr.ScVal.scvBool(upheld),
      xdr.ScVal.scvBytes(identity.sign(rulingMessage(this.#network.rfqContract, rfqId, supplier, upheld))),
    ]);
  }

  /** Anchors the files of an audit that is final. */
  async anchor({ viewKey, identity }: SigningKeys, rfqId: number, seen: Pick<AuditFiles, "reportHash" | "recordHash">): Promise<AuditAnswer> {
    const [{ files }, other, last] = await Promise.all([
      this.#audit(this.#network, this.#reader, viewKey, rfqId),
      askWitness(this.#reader, (witness) => this.#audit(witness.network, witness, viewKey, rfqId)),
      this.#reader.anchored(rfqId),
    ]);
    if (!files || (last?.reportHash === files.reportHash && last.recordHash === files.recordHash)) return { status: "not-waiting" };
    if (files.reportHash !== seen.reportHash || files.recordHash !== seen.recordHash) return { status: "mismatch" };
    if (files.reportHash !== other.files?.reportHash || files.recordHash !== other.files.recordHash) throw new WitnessError();
    const message = anchorMessage(this.#network.rfqContract, rfqId, (last?.seq ?? 0) + 1, files);
    return this.#send(identity, "anchor", rfqId, [
      xdr.ScVal.scvBytes(fromHex(files.reportHash)),
      xdr.ScVal.scvBytes(fromHex(files.recordHash)),
      xdr.ScVal.scvBytes(identity.sign(message)),
    ]);
  }

  /**
   * Says whose a stray deposit is and leaves the signature for that supplier. It works for nobody else.
   * False, with nothing signed, when the chain does not show that deposit.
   */
  async confirmStray({ identity }: SigningKeys, rfqId: number, supplier: string, stray: Stray): Promise<boolean> {
    const has = (found: Stray[]) => found.some(({ changeNote, amount }) => changeNote === stray.changeNote && amount === stray.amount);
    if (!has(await this.#strays(this.#network, rfqId, supplier))) return false;
    if (!has(await askWitness(this.#reader, (witness) => this.#strays(witness.network, rfqId, supplier)))) throw new WitnessError();
    const signature = Uint8Array.from(identity.sign(strayMessage(this.#network.rfqContract, supplier, stray)));
    await this.#server.saveStray(supplier, { ...stray, signature });
    return true;
  }

  #send(identity: Keypair, method: string, rfqId: number, args: xdr.ScVal[]): Promise<AuditAnswer> {
    const { body } = new Contract(this.#network.rfqContract).call(method, nativeToScVal(BigInt(rfqId), { type: "u64" }), ...args);
    if (body.type !== "invokeHostFunction") throw new Error("not a contract call");
    return this.#server.sendAudit(identity, body.invokeHostFunctionOp.hostFunction.toXdr("base64"));
  }
}
