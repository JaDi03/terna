import { PluginExecutionError, type ChannelsClient } from "@openzeppelin/relayer-plugin-channels";
import { Address, buildAuthorizationEntryPreimage, hash, inspectAuthEntry, Keypair, scValToNative, StrKey, xdr } from "@stellar/stellar-sdk";

/** RFQ calls the app makes today; the list grows with its screens. */
const RFQ_CALLS = new Set(["create_rfq", "submit_bid", "award", "declare_void", "cancel", "pay", "refund_bond", "claim_slashed", "return_stray"]);

export interface Contracts {
  rfq: string;
  pool: string;
  usdc: string;
  passphrase: string;
}

/**
 * Of the pool itself, only `transact`. Money leaves to a person's account, never to a contract: a bid
 * deposit sent without its bid would get stuck there.
 */
function isPoolMove(method: string, args: xdr.ScVal[]): boolean {
  if (method !== "transact" || !args[1]) return false;
  const { ext_amount: amount, recipient } = scValToNative(args[1]) as { ext_amount?: unknown; recipient?: unknown };
  if (typeof amount !== "bigint") return false;
  return amount >= 0n || (typeof recipient === "string" && StrKey.isValidEd25519PublicKey(recipient));
}

/** USDC an account sends to a person's account. In a contract it would get stuck. */
function isSend(method: string, args: xdr.ScVal[]): boolean {
  if (method !== "transfer" || !args[1]) return false;
  const recipient = scValToNative(args[1]) as unknown;
  return typeof recipient === "string" && StrKey.isValidEd25519PublicKey(recipient);
}

export interface Call {
  func: string;
  auth: string[];
}

export type RelayResult = { status: "sent"; hash: string } | { status: "refused" } | { status: "unknown" };

/**
 * Who a fee is paid for: anyone, a party to a purchase with bids, or Terna itself. Each has its own daily
 * budget, so strangers can never use up what purchases under way need, nor what closes and expires RFQs.
 */
export type Lane = "start" | "follow" | "own";

export interface Relay {
  submit(call: Call, lane: Lane): Promise<RelayResult>;
}

export interface SignedCall {
  account: string;
  /** The same signature sent twice has the same id. */
  id: string;
  method: string;
  /** Moves money in the pool on its own, the most expensive call. */
  isPoolMove: boolean;
  /** Sends USDC from one account to another, outside the pool. */
  isSend: boolean;
  /** The RFQ it is about, when it names one. */
  rfq: number | null;
}

/** Whether the account really signed this call. What it signed before is public on the ledger. */
function isSigned(entry: xdr.SorobanAuthorizationEntry, call: xdr.InvokeContractArgs, passphrase: string, ledger: number): boolean {
  const { address, credentialType, signers, signatureExpirationLedger: expires } = inspectAuthEntry(entry);
  if (credentialType !== "address" && credentialType !== "addressV2") return false;
  const [signature, ...others] = signers[0]?.signatures ?? [];
  if (!address || !signature || others.length > 0 || signature.publicKey !== address) return false;
  if (expires === null || expires < ledger) return false;
  const asked = entry.rootInvocation.function;
  if (asked.type !== "sorobanAuthorizedFunctionTypeContractFn" || asked.contractFn.toXdr("base64") !== call.toXdr("base64")) return false;
  const payload = hash(buildAuthorizationEntryPreimage(entry, expires, passphrase).toXdr());
  return Keypair.fromPublicKey(address).verify(payload, signature.signature);
}

/** Who signed the call, or null when Terna should not pay for it. A contract cannot sign: its code would run at Terna's cost. */
export function signedCall(call: Call, contracts: Contracts, ledger: number): SignedCall | null {
  try {
    const func = xdr.HostFunction.fromXdr(call.func, "base64");
    if (func.type !== "hostFunctionTypeInvokeContract") return null;
    const { contractAddress, functionName, args } = func.invokeContract;
    const target = Address.fromScAddress(contractAddress).toString();
    const method = new TextDecoder().decode(functionName.bytes);
    const allowed =
      (target === contracts.rfq && RFQ_CALLS.has(method)) ||
      (target === contracts.pool && isPoolMove(method, args)) ||
      (target === contracts.usdc && isSend(method, args));
    if (!allowed) return null;
    const [entry, ...others] = call.auth.map((auth) => xdr.SorobanAuthorizationEntry.fromXdr(auth, "base64"));
    if (!entry || others.length > 0) return null;
    const { address, nonce } = inspectAuthEntry(entry);
    if (!address || !StrKey.isValidEd25519PublicKey(address)) return null;
    if (!isSigned(entry, func.invokeContract, contracts.passphrase, ledger)) return null;
    const [first] = args;
    return {
      account: address,
      id: `${address}/${String(nonce)}`,
      method,
      isPoolMove: target === contracts.pool,
      isSend: target === contracts.usdc,
      rfq: first?.type === "scvU64" ? Number(scValToNative(first)) : null,
    };
  } catch {
    return null;
  }
}

const AUDITOR_CALLS = new Set(["rule_mark", "anchor"]);

/** Whether `func` is one of the calls that carry the auditor's signature as an argument. */
export function isAuditorCall(func: string, rfq: string): boolean {
  try {
    const call = xdr.HostFunction.fromXdr(func, "base64");
    if (call.type !== "hostFunctionTypeInvokeContract") return false;
    const { contractAddress, functionName } = call.invokeContract;
    return Address.fromScAddress(contractAddress).toString() === rfq && AUDITOR_CALLS.has(new TextDecoder().decode(functionName.bytes));
  } catch {
    return false;
  }
}

/** Channels answers with these before it sends a call: it never reached the network. */
const UNSENT_CODES = new Set([
  "INVALID_PARAMS",
  "INVALID_XDR",
  "NO_CHANNELS_CONFIGURED",
  "POOL_CAPACITY",
  "RELAYER_UNAVAILABLE",
  "FAILED_TO_GET_SEQUENCE",
  "ACCOUNT_NOT_FOUND",
  "SIMULATION_FAILED",
  "SIMULATION_NETWORK_ERROR",
  "SIMULATION_RPC_FAILURE",
  "SIMULATION_SIGNED_AUTH_VALIDATION_FAILED",
  "AUTH_EXPIRY_TOO_SHORT",
  "ASSEMBLY_FAILED",
  "FEE_LIMIT_EXCEEDED",
]);

/** Of those, the ones that say Channels itself cannot send now, whatever the call. */
const DOWN_CODES = new Set([
  "NO_CHANNELS_CONFIGURED",
  "POOL_CAPACITY",
  "RELAYER_UNAVAILABLE",
  "FAILED_TO_GET_SEQUENCE",
  "SIMULATION_NETWORK_ERROR",
  "SIMULATION_RPC_FAILURE",
]);
/** How long the backup goes first after Channels did not answer: longer than a person waits to know that a call was lost. */
const REST_MS = 10 * 60_000;

interface ErrorDetails {
  code?: unknown;
  details?: { hash?: unknown } | null;
}

/** The daily fee budget of the API key is spent; nothing was sent. */
const isOutOfBudget = (error: PluginExecutionError, code: unknown) =>
  code === "FEE_LIMIT_EXCEEDED" || error.message.includes("exceeds remaining budget");

/** Channels is down for every call, or no longer takes the API key; nothing was sent. */
const cannotSend = (error: PluginExecutionError, code: unknown) =>
  (typeof code === "string" && DOWN_CODES.has(code)) || error.message === "Unauthorized";

/** Sends calls through OpenZeppelin Channels, which pays the network fee, or through `backup` once its budget is spent or while it is down. */
export class ChannelsRelay implements Relay {
  readonly #client: Pick<ChannelsClient, "submitSorobanTransaction">;
  readonly #backup: Relay;
  readonly #now: () => number;
  #downUntil = 0;

  constructor(client: Pick<ChannelsClient, "submitSorobanTransaction">, backup: Relay, now = Date.now) {
    this.#client = client;
    this.#backup = backup;
    this.#now = now;
  }

  async submit(call: Call, lane: Lane): Promise<RelayResult> {
    if (this.#now() < this.#downUntil) {
      const result = await this.#backup.submit(call, lane);
      if (result.status !== "refused") return result;
    } else if (this.#downUntil > 0) {
      // This call finds out whether Channels is back; the ones that come meanwhile do not wait for it
      this.#downUntil = this.#now() + REST_MS;
    }
    try {
      const { hash } = await this.#client.submitSorobanTransaction(call);
      this.#downUntil = 0;
      return hash ? { status: "sent", hash } : { status: "unknown" };
    } catch (error) {
      // The error object carries the API key in its request settings: log its message only
      console.error("relay:", error instanceof Error ? `${error.name}: ${error.message}` : "unknown error");
      if (!(error instanceof PluginExecutionError)) {
        // It may have been sent all the same, so only the calls after this one go another way
        this.#downUntil = this.#now() + REST_MS;
        return { status: "unknown" };
      }
      const { code, details } = (error.errorDetails ?? {}) as ErrorDetails;
      if (isOutOfBudget(error, code) || cannotSend(error, code)) return this.#backup.submit(call, lane);
      const answered = typeof details?.hash === "string" || (typeof code === "string" && UNSENT_CODES.has(code));
      this.#downUntil = answered ? 0 : this.#now() + REST_MS;
      if (typeof code === "string" && UNSENT_CODES.has(code)) return { status: "refused" };
      // It was sent: whether it got in, failed there or is still on its way, its hash tells
      return typeof details?.hash === "string" ? { status: "sent", hash: details.hash } : { status: "unknown" };
    }
  }
}
