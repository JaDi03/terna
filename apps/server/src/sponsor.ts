import { hkdfSync } from "node:crypto";
import { Asset, Keypair, Operation, rpc, TransactionBuilder, xdr, type Transaction } from "@stellar/stellar-sdk";
import { connect } from "@terna/client";
import type { Network } from "@terna/client/network";

const INCLUSION_FEE = "100";
/** For each operation, when the network is busy. */
const MOST_FEE = "10000";
const VALID_SECS = 60;
/** The ledger takes one transaction of an account at a time, so this many companies can open one at once. */
const SENDERS = 10;

export type OpenResult = { status: "exists" } | { status: "sign"; transaction: string };
export type ConfirmResult = "opened" | "retry";
export type SponsorChain = Pick<rpc.Server, "getAccount" | "getLedgerEntries" | "sendTransaction" | "pollTransaction">;

export interface Sponsor {
  /** With `usdc`, the account can also receive that token. */
  prepare(account: string, usdc: boolean): Promise<OpenResult>;
  confirm(account: string, signature: Uint8Array): Promise<ConfirmResult>;
}

/**
 * Opens accounts that hold 0 XLM: Terna's own account keeps the reserve the network asks for and pays the
 * fee. The transactions come from a few accounts that Terna's key derives and that hold 0 XLM too.
 */
export class StellarSponsor implements Sponsor {
  readonly #chain: SponsorChain;
  /** By company account, what it still has to sign. */
  readonly #pending = new Map<string, { transaction: Transaction; sender: Keypair }>();
  readonly #keypair: Keypair;
  readonly #network: Network;
  readonly #senders: Keypair[];
  #turn = 0;
  #ready: Promise<void> | null = null;

  constructor(network: Network, keypair: Keypair, chain: SponsorChain = connect(network)) {
    this.#network = network;
    this.#keypair = keypair;
    this.#chain = chain;
    this.#senders = Array.from({ length: SENDERS }, (_, i) => {
      const seed = hkdfSync("sha256", keypair.rawSecretKey(), "", `terna/opening-account/v1/${String(i)}`, 32);
      return Keypair.fromRawEd25519Seed(Buffer.from(seed));
    });
  }

  async prepare(account: string, usdc: boolean): Promise<OpenResult> {
    const [exists, trusts] = await Promise.all([this.#exists(account), usdc && this.#trustsUsdc(account)]);
    if (exists && (trusts || !usdc)) return { status: "exists" };
    await this.#openSenders();
    const sender = this.#senders[this.#turn++ % SENDERS] ?? this.#keypair;
    const source = await this.#chain.getAccount(sender.publicKey());
    const payer = this.#keypair.publicKey();
    const builder = new TransactionBuilder(source, { fee: INCLUSION_FEE, networkPassphrase: this.#network.passphrase })
      .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: account, source: payer }));
    if (!exists) builder.addOperation(Operation.createAccount({ destination: account, startingBalance: "0", source: payer }));
    if (usdc) builder.addOperation(Operation.changeTrust({ source: account, asset: this.#usdc }));
    const transaction = builder
      .addOperation(Operation.endSponsoringFutureReserves({ source: account }))
      .setTimeout(VALID_SECS)
      .build();
    const pending = { transaction, sender };
    this.#pending.set(account, pending);
    setTimeout(() => {
      if (this.#pending.get(account) === pending) this.#pending.delete(account);
    }, VALID_SECS * 1000).unref();
    return { status: "sign", transaction: transaction.toXdr() };
  }

  /** Signs and sends only the transaction built above; the caller gives a signature, never a transaction. */
  async confirm(account: string, signature: Uint8Array): Promise<ConfirmResult> {
    const pending = this.#pending.get(account);
    // Another tab of the same company may have asked for a newer one
    if (!pending || !Keypair.fromPublicKey(account).verify(pending.transaction.hash(), signature)) return "retry";
    this.#pending.delete(account);
    const { transaction, sender } = pending;
    transaction.sign(sender, this.#keypair);
    transaction.addSignature(account, Buffer.from(signature).toString("base64"));
    if (await this.#send(transaction)) return "opened";
    const usdc = transaction.operations.some((operation) => operation.type === "changeTrust");
    return (await (usdc ? this.#trustsUsdc(account) : this.#exists(account))) ? "opened" : "retry";
  }

  /** Opens the accounts the transactions come from, all at once, the first time. */
  #openSenders(): Promise<void> {
    this.#ready ??= this.#openMissing().catch((error: unknown) => {
      this.#ready = null;
      throw error;
    });
    return this.#ready;
  }

  async #openMissing(): Promise<void> {
    const exist = await Promise.all(this.#senders.map((sender) => this.#exists(sender.publicKey())));
    const missing = this.#senders.filter((_, i) => !exist[i]);
    if (missing.length === 0) return;
    const source = await this.#chain.getAccount(this.#keypair.publicKey());
    const builder = new TransactionBuilder(source, { fee: INCLUSION_FEE, networkPassphrase: this.#network.passphrase });
    for (const sender of missing) {
      const account = sender.publicKey();
      builder
        .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: account }))
        .addOperation(Operation.createAccount({ destination: account, startingBalance: "0" }))
        .addOperation(Operation.endSponsoringFutureReserves({ source: account }));
    }
    const transaction = builder.setTimeout(VALID_SECS).build();
    transaction.sign(this.#keypair, ...missing);
    if (!(await this.#send(transaction))) throw new Error("the accounts that open others could not be opened");
  }

  /** Whether the transaction got into the ledger, with its fee paid by Terna's account. */
  async #send(transaction: Transaction): Promise<boolean> {
    const paid = TransactionBuilder.buildFeeBumpTransaction(this.#keypair, MOST_FEE, transaction, this.#network.passphrase);
    paid.sign(this.#keypair);
    const sent = await this.#chain.sendTransaction(paid);
    if (sent.status !== "PENDING" && sent.status !== "DUPLICATE") return false;
    const { status } = await this.#chain.pollTransaction(sent.hash, { attempts: 20 });
    return status === rpc.Api.GetTransactionStatus.SUCCESS;
  }

  get #usdc(): Asset {
    return new Asset(this.#network.usdc.code, this.#network.usdc.issuer);
  }

  #trustsUsdc(account: string): Promise<boolean> {
    const accountId = Keypair.fromPublicKey(account).xdrAccountId();
    return this.#isOnLedger(xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({ accountId, asset: this.#usdc.toTrustLineXdrObject() })));
  }

  #exists(account: string): Promise<boolean> {
    return this.#isOnLedger(xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(account).xdrAccountId() })));
  }

  /** Asks for the entry itself: the RPC client's own account lookup calls any failure "not found". */
  async #isOnLedger(key: xdr.LedgerKey): Promise<boolean> {
    return (await this.#chain.getLedgerEntries(key)).entries.length > 0;
  }
}
