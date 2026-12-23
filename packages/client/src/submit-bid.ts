import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { bidContext, NOTE_ENCRYPTION_KEY_BYTES, sealBid } from "./bid-envelope.ts";
import { bondTagNote } from "./bond-tag.ts";
import type { CallStage, ContractCaller } from "./contract-call.ts";
import { bindMessage } from "./create-rfq.ts";
import { Client } from "./generated/terna-rfq.ts";
import { toHex } from "./hex.ts";
import { companyId, type CompanyKeys } from "./keys.ts";
import type { Network } from "./network.ts";
import { noteCommitment, randomElement } from "./poseidon2.ts";
import { joinNotes, type PoolWallet } from "./private-pool.ts";
import { encryptionKeyOf } from "./sealed-box.ts";
import type { TernaServer } from "./server.ts";

export type BidStage = "sealing" | "proving" | CallStage;

export type BidProblem = "bad-price" | "closed" | "too-late" | "not-invited" | "already-bid" | "refused" | "unconfirmed";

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
  readonly #client: Client;

  constructor(network: Network, server: TernaServer, caller: ContractCaller) {
    this.#network = network;
    this.#server = server;
    this.#caller = caller;
    this.#client = new Client({
      contractId: network.rfqContract,
      networkPassphrase: network.passphrase,
      rpcUrl: network.rpcUrl,
    });
  }

  /** Delivers a sealed bid with its deposit. Returns its transaction, or null if only the bid was found on chain. */
  async submit(
    keys: CompanyKeys,
    wallet: PoolWallet,
    rfqId: number,
    price: bigint,
    onStage: (stage: BidStage) => void,
  ): Promise<string | null> {
    const contract = this.#network.rfqContract;
    const supplier = companyId(keys);
    // Either of these would make the bid count as invalid and lose its deposit
    if (price < this.#network.minAmount || price > this.#network.maxAmount) throw new BidError("bad-price");
    if (wallet.noteEncryptionKey.length !== NOTE_ENCRYPTION_KEY_BYTES) throw new Error("the pool cannot encrypt to this key");
    const rfq = (await this.#client.get_rfq({ rfq_id: BigInt(rfqId) })).result.unwrap();
    if (rfq.status.tag !== "Open") throw new BidError("closed");
    if (Number(rfq.close_ts) * 1000 < Date.now() + MIN_TIME_LEFT_MS) throw new BidError("too-late");
    if (!rfq.invited.some((invited) => toHex(invited) === supplier)) throw new BidError("not-invited");
    if ((await this.#commitment(rfqId, supplier)) !== null) throw new BidError("already-bid");

    onStage("sealing");
    const { noteKey, noteEncryptionKey } = wallet;
    const blinding = randomElement();
    const commitment = noteCommitment(price, noteKey, blinding);
    const readers = [
      toHex(rfq.buyer_enc_pk),
      this.#network.auditorEncryptionKey,
      await encryptionKeyOf(keys.encryptionSeed),
    ];
    const [envelope, account] = await Promise.all([
      sealBid(
        { price, noteKey, blinding, noteEncryptionKey },
        readers,
        bidContext(contract, rfqId, supplier),
        rfq.close_round,
        keys.encryptionSeed,
      ),
      keys.throwawayAccount("bid", String(rfqId)),
    ]);
    await this.#server.openAccount(keys, account);
    await joinNotes(this.#caller, this.#network, account, wallet, rfq.bond);
    const tag = await bondTagNote(contract, rfqId, supplier);
    const signature = keys.identity.sign(bindMessage(contract, account.publicKey()));

    for (let attempt = 1; ; attempt++) {
      onStage("proving");
      const { proof, extData } = await wallet.proveSpend(contract, rfq.bond, tag);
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
      if (Number(rfq.close_ts) * 1000 <= Date.now()) throw new BidError("too-late");
      if (attempt === PROOF_ATTEMPTS) throw new BidError("refused");
    }
  }

  async #commitment(rfqId: number, supplier: string): Promise<bigint | null> {
    const { result } = await this.#client.get_bids({ rfq_id: BigInt(rfqId) });
    return result.unwrap().find(([id]) => toHex(id) === supplier)?.[1].c_pay ?? null;
  }
}
