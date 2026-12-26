import { Account, authorizeEntry, Contract, rpc, scValToNative, StrKey, TransactionBuilder, type Keypair, type xdr } from "@stellar/stellar-sdk";
import type { Network } from "./network.ts";
import { askTwo, nodesOf } from "./nodes.ts";
import { connect } from "./rpc-server.ts";
import type { TernaServer } from "./server.ts";

/** Ledgers a signed call stays valid: about two minutes. */
const VALID_LEDGERS = 24;
const LOOK_MS = 1000;
/** Ledgers to let pass after a signature ran out: the next question may go to a node a little behind. */
export const LATE_LEDGERS = 3;
/** Twice what a signature lasts: a network silent for this long is not going to say. */
const GIVE_UP_MS = 4 * 60_000;
const CONTRACT_ERROR = /Error\(Contract, #(\d+)\)/;

export type CallStage = "sending" | "confirming";

export type CallResult =
  | { status: "confirmed"; transaction: string }
  /** The contract said no; `code` is its error number when it gave one. */
  | { status: "refused"; code: number | null }
  /** Its signature ran out before it was seen: it cannot go in any more, so what the chain says now is final. */
  | { status: "expired" }
  /** Nobody knows yet whether it went through: look at the chain before sending it again. */
  | { status: "unknown" };

/** A call ready to send, and the last ledger that takes it. */
export interface SignedCall {
  func: xdr.HostFunction;
  auth: string[];
  validUntil: number;
}

/** Signs what the network asks for a call, and only if it is that call: contract, function and arguments. */
export async function signCall(
  func: xdr.HostFunction,
  entries: xdr.SorobanAuthorizationEntry[],
  signer: Keypair,
  latestLedger: number,
  passphrase: string,
): Promise<SignedCall> {
  if (func.type !== "hostFunctionTypeInvokeContract") throw new Error("not a contract call");
  const wanted = func.invokeContract.toXdr("base64");
  const validUntil = latestLedger + VALID_LEDGERS;
  const auth = await Promise.all(
    entries.map(async (entry) => {
      const asked = entry.rootInvocation.function;
      if (asked.type !== "sorobanAuthorizedFunctionTypeContractFn" || asked.contractFn.toXdr("base64") !== wanted) {
        throw new Error("the network asked to sign another call");
      }
      return (await authorizeEntry(entry, signer, validUntil, passphrase)).toXdr("base64");
    }),
  );
  return { func, auth, validUntil };
}

/** Whether a transaction holds this call, sent by Terna or by its relay on its behalf. */
function holds(envelope: xdr.TransactionEnvelope, func: xdr.HostFunction, passphrase: string): boolean {
  const sent = TransactionBuilder.fromXdr(envelope.toXdr("base64"), passphrase);
  const operation = ("innerTransaction" in sent ? sent.innerTransaction : sent).operations[0];
  return operation?.type === "invokeHostFunction" && operation.func.toXdr("base64") === func.toXdr("base64");
}

type Outcome = { status: "confirmed"; value: unknown } | { status: "refused" | "expired" | "unknown" };

const valueOf = (outcome: Outcome) => ("value" in outcome ? String(outcome.value) : "");

/** How a call ended as one node tells it, or null while it can still go in. */
async function endOf(network: Network, { func, validUntil }: SignedCall, hash: string | null): Promise<Outcome | null> {
  const server = connect(network);
  let ledger: number;
  if (hash === null) {
    ledger = (await server.getLatestLedger()).sequence;
  } else {
    const found = await server.getTransaction(hash);
    ledger = found.latestLedger;
    if (found.status !== rpc.Api.GetTransactionStatus.NOT_FOUND && holds(found.envelopeXdr, func, network.passphrase)) {
      if (found.status === rpc.Api.GetTransactionStatus.FAILED) return { status: "refused" };
      return { status: "confirmed", value: found.returnValue && (scValToNative(found.returnValue) as unknown) };
    }
  }
  return ledger > validUntil + LATE_LEDGERS ? { status: "expired" } : null;
}

/**
 * How a call that was sent ended, once two nodes say the same: on the word of one, money could be sent again.
 * A failed request is never taken as an answer: it asks again until the call is in, or its signature runs out.
 * `hash` is null when the relay did not say which one it is.
 */
export async function outcomeOf(network: Network, call: SignedCall, hash: string | null): Promise<Outcome> {
  const giveUp = Date.now() + GIVE_UP_MS;
  while (Date.now() < giveUp) {
    try {
      const [one, two] = await askTwo(nodesOf(network), (node) => endOf(node, call, hash));
      if (one && one.status === two?.status && valueOf(one) === valueOf(two)) return one;
    } catch {
      // Asked again below
    }
    await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
  }
  return { status: "unknown" };
}

/** Calls a contract from an account with no XLM: the account signs and Terna's relay sends. */
export class ContractCaller {
  readonly rpc: rpc.Server;
  readonly #network: Network;
  readonly #server: TernaServer;

  constructor(network: Network, server: TernaServer) {
    this.#network = network;
    this.#server = server;
    this.rpc = connect(network);
  }

  /** Whether a transaction went in and its call failed there. */
  async hasFailed(hash: string): Promise<boolean> {
    return (await this.rpc.getTransaction(hash)).status === rpc.Api.GetTransactionStatus.FAILED;
  }

  /** `onSigned` runs right before the call is sent, with the last ledger that takes it. */
  async call(
    contract: string,
    method: string,
    args: xdr.ScVal[],
    signer: Keypair,
    onStage: (stage: CallStage) => void,
    onSigned?: (validUntil: number) => void,
  ): Promise<CallResult> {
    // The relay picks the real source account, so the simulation runs from an empty one
    const nobody = new Account(StrKey.encodeEd25519PublicKey(Buffer.alloc(32)), "0");
    const transaction = new TransactionBuilder(nobody, { fee: "100", networkPassphrase: this.#network.passphrase })
      .addOperation(new Contract(contract).call(method, ...args))
      .setTimeout(60)
      .build();
    const simulation = await this.rpc.simulateTransaction(transaction);
    if (rpc.Api.isSimulationError(simulation)) {
      const code = CONTRACT_ERROR.exec(simulation.error)?.[1];
      return { status: "refused", code: code ? Number(code) : null };
    }
    const operation = transaction.operations[0];
    if (operation?.type !== "invokeHostFunction") throw new Error("not a contract call");
    const entries = simulation.result?.auth ?? [];
    const signed = await signCall(operation.func, entries, signer, simulation.latestLedger, this.#network.passphrase);

    onSigned?.(signed.validUntil);
    onStage("sending");
    const sent = await this.#server.relay(signed.func.toXdr("base64"), signed.auth);
    if (sent.status === "refused") return { status: "refused", code: null };

    onStage("confirming");
    const hash = sent.status === "sent" ? sent.hash : null;
    const { status } = await outcomeOf(this.#network, signed, hash);
    if (status === "refused") return { status, code: null };
    return status === "confirmed" && hash !== null ? { status, transaction: hash } : { status: status === "expired" ? status : "unknown" };
  }
}
