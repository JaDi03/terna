import { Keypair, StrKey, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { fromHex, toHex } from "./hex.ts";
import { companyId, type CompanyKeys } from "./keys.ts";
import { accountMessage, auditMessage, isCompanyName, supplierMessage } from "./messages.ts";
import { strayMessage, type SignedStray } from "./stray.ts";
import type { Network } from "./network.ts";
import { encryptionKeyOf } from "./sealed-box.ts";

export type ServerProblem = "limit" | "refused" | "conflict" | "unavailable";

export class ServerError extends Error {
  readonly problem: ServerProblem;

  constructor(problem: ServerProblem) {
    super(`server: ${problem}`);
    this.problem = problem;
  }
}

export interface SupplierContact {
  identity: string;
  name: string;
  encryptionKey: string;
}

export type RelayAnswer = { status: "sent"; hash: string } | { status: "refused" | "unknown" };

const OPEN_ATTEMPTS = 3;

const isUsdcTrustline = (operation: Transaction["operations"][number], account: string, usdc: Network["usdc"]) =>
  operation.type === "changeTrust" &&
  operation.source === account &&
  "issuer" in operation.line &&
  operation.line.code === usdc.code &&
  operation.line.issuer === usdc.issuer;

/**
 * True only for "Terna keeps the reserve of this account, new and empty", which is all a company
 * ever signs here. With `usdc`, the account may also start accepting that token.
 */
export function isAccountOpening(transaction: Transaction, account: string, usdc?: Network["usdc"]): boolean {
  const operations = transaction.operations.filter((operation) => !(usdc && isUsdcTrustline(operation, account, usdc)));
  if (transaction.operations.length - operations.length > 1) return false;
  const [begin, second, third] = operations;
  const opens = second?.type === "createAccount";
  const create = opens ? second : undefined;
  const end = opens ? third : second;
  if (!opens && !usdc) return false;
  return (
    operations.length === (opens ? 3 : 2) &&
    transaction.operations[0] === begin &&
    transaction.operations.at(-1) === end &&
    transaction.source !== account &&
    begin?.type === "beginSponsoringFutureReserves" &&
    begin.source !== account &&
    begin.sponsoredId === account &&
    (!create || (create.source !== account && create.destination === account)) &&
    end?.type === "endSponsoringFutureReserves" &&
    end.source === account
  );
}

/** Terna's server. It never receives a key, a price or a readable request. */
export class TernaServer {
  readonly #network: Network;
  readonly #baseUrl: string;

  constructor(network: Network, baseUrl = "") {
    this.#network = network;
    this.#baseUrl = baseUrl;
  }

  async #send(path: string, init?: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(`${this.#baseUrl}/api${path}`, { ...init, signal: AbortSignal.timeout(60_000) });
    } catch {
      throw new ServerError("unavailable");
    }
    if (response.ok || response.status === 404) return response;
    if (response.status === 429) throw new ServerError("limit");
    if (response.status === 409) throw new ServerError("conflict");
    throw new ServerError(response.status < 500 ? "refused" : "unavailable");
  }

  async #post(path: string, body: unknown): Promise<unknown> {
    const headers = { "Content-Type": "application/json" };
    const response = await this.#send(path, { method: "POST", headers, body: JSON.stringify(body) });
    if (!response.ok) throw new ServerError("unavailable");
    const answer = (await response.json().catch(() => null)) as unknown;
    if (typeof answer !== "object" || answer === null) throw new ServerError("unavailable");
    return answer;
  }

  /** Makes sure the account exists on Stellar, at no cost to the company. */
  async openAccount(keys: CompanyKeys, account: Keypair, { usdc = false } = {}): Promise<void> {
    const address = account.publicKey();
    const signature = toHex(keys.identity.sign(accountMessage(this.#network.rfqContract, address)));
    for (let attempt = 0; attempt < OPEN_ATTEMPTS; attempt++) {
      const answer = (await this.#post("/accounts", { account: address, identity: companyId(keys), signature, usdc })) as {
        status?: unknown;
        transaction?: unknown;
      };
      if (answer.status === "exists") return;
      if (typeof answer.transaction !== "string") throw new ServerError("unavailable");
      const transaction = TransactionBuilder.fromXdr(answer.transaction, this.#network.passphrase);
      if (!("operations" in transaction) || "innerTransaction" in transaction) throw new ServerError("refused");
      if (!isAccountOpening(transaction, address, usdc ? this.#network.usdc : undefined)) throw new ServerError("refused");
      const confirmation = { account: address, signature: toHex(account.sign(transaction.hash())) };
      const result = (await this.#post("/accounts/confirm", confirmation)) as { status?: unknown };
      if (result.status === "opened") return;
    }
    throw new ServerError("unavailable");
  }

  relay(func: string, auth: string[]): Promise<RelayAnswer> {
    return this.#sent("/relay", { func, auth });
  }

  async #sent(path: string, body: unknown): Promise<RelayAnswer> {
    let answer: { status?: unknown; hash?: unknown };
    try {
      answer = (await this.#post(path, body)) as typeof answer;
    } catch (error) {
      // No answer is not a no: the call may be on its way to the network
      if (error instanceof ServerError && error.problem === "unavailable") return { status: "unknown" };
      throw error;
    }
    if (answer.status === "sent" && typeof answer.hash === "string") return { status: "sent", hash: answer.hash };
    return { status: answer.status === "refused" ? "refused" : "unknown" };
  }

  /** Sends what the auditor signed; Terna pays the network fee. */
  async sendAudit(auditor: Keypair, func: string): Promise<RelayAnswer> {
    const signature = toHex(auditor.sign(auditMessage(this.#network.rfqContract, func)));
    return this.#sent("/audit", { func, signature });
  }

  /** Keeps the auditor's word on a stray deposit until its supplier takes it back. */
  async saveStray(supplier: string, { changeNote, amount, signature }: SignedStray): Promise<void> {
    const body = { supplier, changeNote: changeNote.toString(), amount: amount.toString(), signature: toHex(signature) };
    await this.#post("/strays", body);
  }

  /** The stray deposits the auditor confirmed for a supplier, without any it did not sign. */
  async signedStrays(supplier: string): Promise<SignedStray[]> {
    const response = await this.#send(`/strays/${supplier}`);
    if (!response.ok) throw new ServerError("unavailable");
    const { strays } = (await response.json()) as { strays: { changeNote: string; amount: string; signature: string }[] };
    const auditor = Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(fromHex(this.#network.auditorIdentity)));
    return strays
      .map((stray) => ({ changeNote: BigInt(stray.changeNote), amount: BigInt(stray.amount), signature: fromHex(stray.signature) }))
      .filter((stray) => auditor.verify(strayMessage(this.#network.rfqContract, supplier, stray), stray.signature));
  }

  async saveRequest(hash: string, body: Uint8Array<ArrayBuffer>): Promise<void> {
    const response = await this.#send(`/requests/${hash}`, { method: "PUT", body });
    if (!response.ok) throw new ServerError("unavailable");
  }

  /** Null when the server does not have it. */
  async request(hash: string): Promise<Uint8Array<ArrayBuffer> | null> {
    const response = await this.#send(`/requests/${hash}`);
    if (response.status === 404) return null;
    if (!response.ok) throw new ServerError("unavailable");
    return new Uint8Array(await response.arrayBuffer());
  }

  async askToSupply(keys: CompanyKeys, name: string): Promise<void> {
    const encryptionKey = await encryptionKeyOf(keys.encryptionSeed);
    const signature = toHex(keys.identity.sign(supplierMessage(this.#network.rfqContract, name, encryptionKey)));
    await this.#post("/suppliers", { identity: companyId(keys), name, encryptionKey, signature });
  }

  /** Contacts whose own signature checks out, so the server cannot swap a supplier's key. */
  async suppliers(): Promise<Map<string, SupplierContact>> {
    const response = await this.#send("/suppliers");
    if (!response.ok) throw new ServerError("unavailable");
    const { suppliers } = (await response.json()) as { suppliers: (SupplierContact & { signature: string })[] };
    const contacts = new Map<string, SupplierContact>();
    for (const { identity, name, encryptionKey, signature } of suppliers) {
      try {
        const key = Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(fromHex(identity)));
        const message = supplierMessage(this.#network.rfqContract, name, encryptionKey);
        if (isCompanyName(name) && key.verify(message, fromHex(signature))) {
          contacts.set(identity, { identity, name, encryptionKey });
        }
      } catch {
        // An unreadable entry is left out
      }
    }
    return contacts;
  }
}
