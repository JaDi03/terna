import { Asset, Operation, rpc, TransactionBuilder, type Keypair } from "@stellar/stellar-sdk";
import { connect, formatUsdc, usdcBalance, type Network } from "@terna/client";

const FEE = "10000";
const VALID_SECS = 60;

/** `ready`: the company already has that much waiting to be deposited. */
export type TopUp = { status: "sent"; hash: string } | { status: "ready" | "refused" | "unknown" };
export type TreasuryChain = Pick<rpc.Server, "getAccount" | "getLedgerEntries" | "sendTransaction" | "pollTransaction">;

export interface Treasury {
  /** Throws only when nothing was sent. */
  send(account: string, amount: bigint): Promise<TopUp>;
}

/** The account with the test USDC the demo companies are topped up from. */
export class StellarTreasury implements Treasury {
  readonly #network: Network;
  readonly #keypair: Keypair;
  readonly #chain: TreasuryChain;
  /** The ledger takes one transaction of an account at a time. */
  #last: Promise<unknown> = Promise.resolve();

  constructor(network: Network, keypair: Keypair, chain: TreasuryChain = connect(network)) {
    this.#network = network;
    this.#keypair = keypair;
    this.#chain = chain;
  }

  send(account: string, amount: bigint): Promise<TopUp> {
    const sent = this.#last.then(() => this.#send(account, amount));
    this.#last = sent.catch(() => undefined);
    return sent;
  }

  async #send(account: string, amount: bigint): Promise<TopUp> {
    const balance = await usdcBalance({ rpc: this.#chain }, this.#network, account);
    if (balance === null) return { status: "refused" };
    if (balance >= amount) return { status: "ready" };
    const source = await this.#chain.getAccount(this.#keypair.publicKey());
    const asset = new Asset(this.#network.usdc.code, this.#network.usdc.issuer);
    const transaction = new TransactionBuilder(source, { fee: FEE, networkPassphrase: this.#network.passphrase })
      .addOperation(Operation.payment({ destination: account, asset, amount: formatUsdc(amount) }))
      .setTimeout(VALID_SECS)
      .build();
    transaction.sign(this.#keypair);
    try {
      const { status, hash } = await this.#chain.sendTransaction(transaction);
      if (status !== "PENDING" && status !== "DUPLICATE") return { status: "refused" };
      const final = await this.#chain.pollTransaction(hash, { attempts: 20 });
      if (final.status === rpc.Api.GetTransactionStatus.SUCCESS) return { status: "sent", hash };
      return { status: final.status === rpc.Api.GetTransactionStatus.FAILED ? "refused" : "unknown" };
    } catch {
      return { status: "unknown" };
    }
  }
}
