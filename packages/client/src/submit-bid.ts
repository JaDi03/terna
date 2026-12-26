import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { bidContext, NOTE_ENCRYPTION_KEY_BYTES, sealBid } from "./bid-envelope.ts";
import { bondTagNote } from "./bond-tag.ts";
import type { CallStage, ContractCaller } from "./contract-call.ts";
import { bindMessage } from "./create-rfq.ts";
import { publishedAt } from "./drand.ts";
import { companyId, type CompanyKeys } from "./keys.ts";
import type { Network } from "./network.ts";
import { askTwo, WitnessError } from "./nodes.ts";
import { noteCommitment, randomElement } from "./poseidon2.ts";
import { joinNotes, type PoolWallet } from "./private-pool.ts";
import { RfqReader, type RfqView } from "./rfq.ts";
import { encryptionKeyOf } from "./sealed-box.ts";
import type { TernaServer } from "./server.ts";
import { agreedRfq } from "./witness.ts";

export type BidStage = "sealing" | "proving" | CallStage;

export type BidProblem = "bad-price" | "closed" | "too-late" | "not-invited" | "already-bid" | "deposit-alone" | "refused" | "unconfirmed";

export class BidError extends Error {
  readonly problem: BidProblem;

  constructor(problem: BidProblem) {
    super(`bid: ${problem}`);
    this.problem = problem;
  }
}

/** Sealing, proving and sending must fit before the deadline. */
const MIN_TIME_LEFT_MS = 60_000;
/** The pool changes while a proof is made; a second proof on fresh state settles it. */
const PROOF_ATTEMPTS = 2;

export class BidSubmitter {
  readonly #network: Network;
  readonly #server: TernaServer;
  readonly #caller: ContractCaller;
  readonly #reader: RfqReader;

  constructor(network: Network, server: TernaServer, caller: ContractCaller, reader = new RfqReader(network)) {
    this.#network = network;
    this.#server = server;
    this.#caller = caller;
    this.#reader = reader;
  }

  /** Delivers a sealed bid with its deposit to the RFQ `seen` on screen. Returns its transaction, or null if only the bid was found on chain. */
  submit(
    keys: CompanyKeys,
    wallet: PoolWallet,
    seen: RfqView,
    price: bigint,
    onStage: (stage: BidStage) => void,
  ): Promise<string | null> {
    return wallet.alone(() => this.#submit(keys, wallet, seen, price, onStage));
  }

  async #submit(
    keys: CompanyKeys,
    wallet: PoolWallet,
    seen: RfqView,
    price: bigint,
    onStage: (stage: BidStage) => void,
  ): Promise<string | null> {
    const contract = this.#network.rfqContract;
    const rfqId = seen.id;
    const supplier = companyId(keys);
    // Either of these would make the bid count as invalid and lose its deposit
    if (price < this.#network.minAmount || price > this.#network.maxAmount) throw new BidError("bad-price");
    if (wallet.noteEncryptionKey.length !== NOTE_ENCRYPTION_KEY_BYTES) throw new Error("the pool cannot encrypt to this key");
    const rfq = await agreedRfq(this.#reader, seen);
    if (rfq.phase !== "open" && rfq.phase !== "opening") throw new BidError("closed");
    if (rfq.closesAt.getTime() < Date.now() + MIN_TIME_LEFT_MS) throw new BidError("too-late");
    // Sealed to an earlier round, the price could be read before the deadline
    if (publishedAt(rfq.drandRound) < rfq.closesAt) throw new WitnessError();
    if (!rfq.invited.includes(supplier)) throw new BidError("not-invited");
    if ((await this.#commitment(rfqId, supplier)) !== null) throw new BidError("already-bid");

    onStage("sealing");
    const { noteKey, noteEncryptionKey } = wallet;
    const blinding = randomElement();
    const commitment = noteCommitment(price, noteKey, blinding);
    const readers = [
      rfq.buyerEncryptionKey,
      this.#network.auditorEncryptionKey,
      await encryptionKeyOf(keys.encryptionSeed),
    ];
    const [envelope, account] = await Promise.all([
      sealBid(
        { price, noteKey, blinding, noteEncryptionKey },
        readers,
        bidContext(contract, rfqId, supplier),
        rfq.drandRound,
        keys.encryptionSeed,
      ),
      keys.throwawayAccount("bid", String(rfqId)),
    ]);
    await this.#server.openAccount(keys, account);
    await joinNotes(this.#caller, this.#network, this.#server, keys, wallet, rfq.bond);
    const tag = await bondTagNote(contract, rfqId, supplier);
    const signature = keys.identity.sign(bindMessage(contract, account.publicKey()));

    for (let attempt = 1; ; attempt++) {
      onStage("proving");
      const { proof, extData, spent } = await wallet.proveSpend(contract, rfq.bond, tag);
      const args = [
        nativeToScVal(BigInt(rfqId), { type: "u64" }),
        Address.fromString(account.publicKey()).toScVal(),
        xdr.ScVal.scvBytes(keys.identity.rawPublicKey()),
        xdr.ScVal.scvBytes(signature),
        nativeToScVal(commitment, { type: "u256" }),
        xdr.ScVal.scvBytes(envelope),
        xdr.ScVal.fromXdr(proof, "base64"),
        xdr.ScVal.fromXdr(extData, "base64"),
      ];
      const result = await this.#caller.call(contract, "submit_bid", args, account, onStage);
      if (result.status === "confirmed") return result.transaction;
      const found = await this.#commitment(rfqId, supplier).catch(() => {
        throw new BidError("unconfirmed");
      });
      if (found === commitment) return null;
      if (found !== null) throw new BidError("already-bid");
      if (result.status === "unknown") throw new BidError("unconfirmed");
      const left = await spent().catch(() => {
        throw new BidError("unconfirmed");
      });
      // Whoever sent it, another try would pay a second deposit
      if (left) throw new BidError("deposit-alone");
      if (rfq.closesAt.getTime() <= Date.now()) throw new BidError("too-late");
      if (attempt === PROOF_ATTEMPTS) throw new BidError("refused");
    }
  }

  /** The bid of `supplier`, as two nodes see it: on the word of one, a bid could look delivered and not be. */
  async #commitment(rfqId: number, supplier: string): Promise<bigint | null> {
    const [one, two] = await askTwo(this.#reader.nodes, async (node) => {
      const bid = (await node.bids(rfqId)).find(({ supplier: id }) => id === supplier);
      return bid ? BigInt(bid.commitment) : null;
    });
    if (one !== two) throw new WitnessError();
    return one;
  }
}
