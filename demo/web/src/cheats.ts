import { Account, Contract, nativeToScVal, rpc, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { Awarder, closeSignature, ContractCaller, publishedAt, Settler, type AwardProver, type CompanyKeys, type PoolWallet } from "@terna/client";
import { network, reader, server } from "@terna/web/chain.ts";

/** What the tour tries against the contract, on the purchase under way. */
export type Cheat = "early" | "higher" | "less";

/** The contract's own errors: contracts/terna-rfq/src/errors.rs. */
export const REFUSALS: Record<Cheat, { code: number; name: string }> = {
  early: { code: 18, name: "TooEarly" },
  higher: { code: 29, name: "InvalidAwardProof" },
  less: { code: 26, name: "WrongPaymentNote" },
};

const WRONG_STATUS = 11;
const CONTRACT_ERROR = /Error\(Contract, #(\d+)\)/;
const ROUND_MS = 3000;
const LOOKS = 5;
const LOOK_MS = 1500;
/** What the buyer keeps for itself: 1 USDC. */
const KEPT = 10_000_000n;

/** The contract's answer to an attempt, by its error number. Null when it would have let it through. */
class Answer extends Error {
  readonly code: number | null;

  constructor(code: number | null) {
    super(`the contract answered ${String(code)}`);
    this.code = code;
  }
}

/** Asks the contract without signing or sending: what it says ends the attempt. */
async function answerOf(node: rpc.Server, method: string, args: xdr.ScVal[]): Promise<never> {
  const nobody = new Account(StrKey.encodeEd25519PublicKey(Buffer.alloc(32)), "0");
  for (let look = 1; ; look++) {
    const transaction = new TransactionBuilder(nobody, { fee: "100", networkPassphrase: network.passphrase })
      .addOperation(new Contract(network.rfqContract).call(method, ...args))
      .setTimeout(60)
      .build();
    const simulation = await node.simulateTransaction(transaction);
    if (!rpc.Api.isSimulationError(simulation)) throw new Answer(null);
    const code = CONTRACT_ERROR.exec(simulation.error)?.[1];
    if (code === undefined) throw new Error(simulation.error);
    // The node may not know yet of the step before this one
    if (Number(code) !== WRONG_STATUS || look === LOOKS) throw new Answer(Number(code));
    await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
  }
}

/** Takes the calls of the app's own code to the contract, changes them, and only asks. */
class CheatingCaller extends ContractCaller {
  readonly #change: (args: xdr.ScVal[]) => xdr.ScVal[];

  constructor(change: (args: xdr.ScVal[]) => xdr.ScVal[] = (args) => args) {
    super(network, server);
    this.#change = change;
  }

  override call(...[contract, method, args, ...rest]: Parameters<ContractCaller["call"]>): ReturnType<ContractCaller["call"]> {
    // Joining notes of the balance is not part of the cheat
    if (contract !== network.rfqContract) return super.call(contract, method, args, ...rest);
    return answerOf(this.rpc, method, this.#change(args));
  }
}

const bytes = (hex: string) => xdr.ScVal.scvBytes(Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16)));

/** Tries to open the quotes now, with the newest key drand has published. */
async function openEarly(id: number): Promise<unknown> {
  const { drandRound } = await reader.rfq(id);
  const ahead = Math.ceil((publishedAt(drandRound).getTime() - Date.now()) / ROUND_MS) + 1;
  const signature = await closeSignature(drandRound - BigInt(Math.max(1, ahead)));
  return new CheatingCaller().call(
    network.rfqContract,
    "close",
    [nativeToScVal(BigInt(id), { type: "u64" }), xdr.ScVal.scvBytes(signature)],
    undefined as never,
    () => undefined,
  );
}

/** Tries to award to the higher price, with the proof of the real winner: nobody can make one for a higher price. */
function awardHigher({ keys, wallet, lowest, higher }: Target, id: number): Promise<unknown> {
  if (higher === null) throw new Error("there is no higher quote");
  const caller = new CheatingCaller((args) => args.toSpliced(1, 1, bytes(higher)));
  return new Awarder(network, reader, caller).award(keys, id, lowest.supplier, wallet.proveAward, () => undefined);
}

/** Tries to pay the winner 1 USDC less than its quote, with a proof that is valid for the pool. */
function payLess({ keys, wallet, lowest }: Target, id: number): Promise<unknown> {
  const short: PoolWallet = {
    ...wallet,
    provePayment: (payment, noticeKey) => wallet.provePayment({ ...payment, amount: payment.amount - KEPT }, noticeKey),
  };
  return new Settler(network, reader, new CheatingCaller(), server).pay(keys, short, id, lowest, () => undefined);
}

/** The buyer whose purchase it is, and its quotes. */
export interface Target {
  keys: CompanyKeys;
  wallet: PoolWallet & { proveAward: AwardProver };
  lowest: { supplier: string; price: bigint };
  /** Who asked more than the lowest, if anyone did. */
  higher: string | null;
}

/** Makes an attempt and gives the contract's answer: its error number, or null if it would have gone through. */
export async function attempt(cheat: Cheat, id: number, target: Target | null): Promise<number | null> {
  try {
    if (cheat === "early") await openEarly(id);
    else if (!target) throw new Error("no purchase to try it on");
    else await (cheat === "higher" ? awardHigher : payLess)(target, id);
  } catch (answer) {
    if (answer instanceof Answer) return answer.code;
    throw answer;
  }
  throw new Error("the attempt ended without an answer");
}
