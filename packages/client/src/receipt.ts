import { Address, Keypair, StrKey } from "@stellar/stellar-sdk";
import { awardInputs, type AwardInputs, type AwardProver } from "./award.ts";
import { acceptsProof } from "./award-verifier.ts";
import { parseFile } from "./check-record.ts";
import { fromHex, toHex } from "./hex.ts";
import { companyId, type CompanyKeys } from "./keys.ts";
import { formatUsdc, parseUsdc } from "./money.ts";
import type { Network } from "./network.ts";
import { askTwo, WitnessError } from "./nodes.ts";
import { openBids, type OpenedBid } from "./open-bids.ts";
import type { RfqReader } from "./rfq.ts";
import { agreedBids } from "./witness.ts";

type Bytes = Uint8Array<ArrayBuffer>;

export const RECEIPT_FORMAT = "terna-payment-receipt/v1";
/** Its own, so that this signature never stands for anything else an identity signs. */
const DOMAIN = new TextEncoder().encode("terna/receipt/v1");
const CURRENCY = "USDC";
const MOST_UNITS = 2n ** 64n - 1n;

const PROOF = /^[0-9a-f]{512}$/;
const SIGNATURE = /^[0-9a-f]{128}$/;
const COMPANY = /^[0-9a-f]{64}$/;

interface Receipt {
  rfq: number;
  supplier: string;
  amount: bigint;
  proof: Bytes;
  signature: Bytes;
}

export type ReceiptCheck =
  | { state: "other-contract" }
  /** Not what the winner made, or not what the contract holds. Nothing in it can be believed. */
  | { state: "invalid"; rfq: number | null }
  | { state: "unpaid"; rfq: number }
  | { state: "authentic"; rfq: number; supplier: string; amount: bigint };

export type ReceiptProblem = "not-paid" | "cannot-open" | "rejected";

export class ReceiptError extends Error {
  readonly problem: ReceiptProblem;

  constructor(problem: ReceiptProblem) {
    super(`receipt: ${problem}`);
    this.problem = problem;
  }
}

export const receiptFile = (rfq: number): string => `terna-rfq-${String(rfq)}-receipt.json`;

/** Units of an amount written exactly as `formatUsdc` writes it, or null. */
function readAmount(text: unknown): bigint | null {
  if (typeof text !== "string") return null;
  const units = parseUsdc(text.replaceAll(",", ""));
  return units !== null && units > 0n && units <= MOST_UNITS && formatUsdc(units) === text ? units : null;
}

/** What the winner signs. The contract is another one on each network. */
export async function receiptMessage(contract: string, { rfq, amount, proof }: Pick<Receipt, "rfq" | "amount" | "proof">): Promise<Bytes> {
  const numbers = new DataView(new ArrayBuffer(16));
  numbers.setBigUint64(0, BigInt(rfq));
  numbers.setBigUint64(8, amount);
  const address = Uint8Array.from(Address.fromString(contract).toScVal().toXdr());
  const proofHash = new Uint8Array(await crypto.subtle.digest("SHA-256", proof));
  return Uint8Array.from([DOMAIN, address, new Uint8Array(numbers.buffer), proofHash].flatMap((part) => [...part]));
}

function write(network: Pick<Network, "passphrase" | "rfqContract">, { rfq, supplier, amount, proof, signature }: Receipt): string {
  const content = {
    format: RECEIPT_FORMAT,
    network: network.passphrase,
    contract: network.rfqContract,
    rfq,
    supplier,
    amount: formatUsdc(amount),
    currency: CURRENCY,
    proof: toHex(proof),
    signature: toHex(signature),
  };
  return `${JSON.stringify(content, null, 2)}\n`;
}

const withoutSpaces = (text: string) => text.replaceAll(/\s/g, "");

/** The receipt in `file`, or null unless it holds exactly the fields of one: what is not signed must not travel in it. */
function read(network: Pick<Network, "passphrase" | "rfqContract">, content: Record<string, unknown>, file: Bytes): Receipt | null {
  const { rfq, supplier, proof, signature } = content;
  const amount = readAmount(content.amount);
  if (typeof rfq !== "number" || !Number.isSafeInteger(rfq) || rfq < 1 || amount === null) return null;
  if (content.currency !== CURRENCY || typeof supplier !== "string" || !COMPANY.test(supplier)) return null;
  if (typeof proof !== "string" || !PROOF.test(proof) || typeof signature !== "string" || !SIGNATURE.test(signature)) return null;
  const receipt = { rfq, supplier, amount, proof: fromHex(proof), signature: fromHex(signature) };
  return withoutSpaces(write(network, receipt)) === withoutSpaces(new TextDecoder().decode(file)) ? receipt : null;
}

function isSigned(message: Bytes, supplier: string, signature: Bytes): boolean {
  try {
    return Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(fromHex(supplier))).verify(message, signature);
  } catch {
    return false;
  }
}

/**
 * The award circuit with one quote and `amount` as both the lowest and the highest price it takes: its proof says
 * that the quote is for exactly `amount`, and shows neither the winner's key in the pool nor the blinding.
 */
const amountInputs = (bid: OpenedBid, amount: bigint): AwardInputs =>
  awardInputs({ minAmount: amount, maxAmount: amount }, [bid.supplier], [bid], bid.supplier);

type Nodes = Pick<RfqReader, "nodes">;

/** Whether two nodes say there is no such RFQ. */
async function isMissing({ nodes }: Nodes, id: number): Promise<boolean> {
  const counts = await askTwo(nodes, (node) => node.count());
  return counts.every((count) => id > count);
}

/**
 * Whether `file` proves what the winner of an RFQ was paid. The contract says who won, with which quote and that it
 * was paid, and two nodes have to agree on it; the winner's signature, who made the file; and the proof, the amount.
 * The nodes are asked about the RFQ alone: the amount and the proof stay on this device.
 * `file` must be one whose `format` is a receipt's.
 */
export async function checkReceipt(
  network: Pick<Network, "passphrase" | "rfqContract">,
  reader: Nodes,
  file: Bytes,
  accepts: typeof acceptsProof = acceptsProof,
): Promise<ReceiptCheck> {
  const content = parseFile(file);
  if (content?.format !== RECEIPT_FORMAT) return { state: "invalid", rfq: null };
  if (content.contract !== network.rfqContract || content.network !== network.passphrase) return { state: "other-contract" };
  const receipt = read(network, content, file);
  if (!receipt) return { state: "invalid", rfq: null };
  const { rfq: id, supplier, amount, proof, signature } = receipt;

  let found;
  try {
    found = await agreedBids(reader, id);
  } catch (error) {
    if (!(error instanceof WitnessError) && (await isMissing(reader, id))) return { state: "invalid", rfq: id };
    throw error;
  }
  const { rfq, bids } = found;
  if (rfq.phase !== "paid") return { state: "unpaid", rfq: id };
  const bid = bids.find((one) => one.supplier === supplier);
  if (!bid || rfq.winner !== supplier) return { state: "invalid", rfq: id };
  if (!isSigned(await receiptMessage(network.rfqContract, receipt), supplier, signature)) return { state: "invalid", rfq: id };

  const inputs = amountInputs({ supplier, commitment: BigInt(bid.commitment), standing: "valid", secret: null }, amount);
  return accepts(proof, inputs) ? { state: "authentic", rfq: id, supplier, amount } : { state: "invalid", rfq: id };
}

export type ReceiptStage = "proving" | "checking";

/** The receipt of the RFQ this company won, once it passes the same check whoever gets it will make. */
export async function makeReceipt(
  network: Network,
  reader: Nodes,
  keys: CompanyKeys,
  id: number,
  prove: AwardProver,
  onStage: (stage: ReceiptStage) => void,
  accepts: typeof acceptsProof = acceptsProof,
): Promise<string> {
  onStage("proving");
  const supplier = companyId(keys);
  const { rfq, bids } = await agreedBids(reader, id);
  if (rfq.phase !== "paid" || rfq.winner !== supplier) throw new ReceiptError("not-paid");
  const own = bids.filter((bid) => bid.supplier === supplier);
  const [opened] = await openBids(network, rfq, own, [supplier], keys.encryptionSeed);
  if (!opened?.secret || opened.standing !== "valid") throw new ReceiptError("cannot-open");
  const amount = opened.secret.price;
  const proof = await prove(amountInputs(opened, amount));
  const signature = Uint8Array.from(keys.identity.sign(await receiptMessage(network.rfqContract, { rfq: id, amount, proof })));
  const text = write(network, { rfq: id, supplier, amount, proof, signature });

  // The prover gives an answer even for a wrong amount: only the verifier tells
  onStage("checking");
  const check = await checkReceipt(network, reader, new TextEncoder().encode(text), accepts);
  if (check.state !== "authentic") throw new ReceiptError("rejected");
  return text;
}
