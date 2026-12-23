import { Contract, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { awardEnds, publishedAt, type RfqView } from "@terna/client";
import type { Relay } from "./relay.ts";

const TICK_MS = 10_000;
/** For the round to reach drand's public servers, and for a ledger to pass the time an RFQ expires. */
const SETTLE_MS = 2_000;
const FIRST_RETRY_MS = 15_000;
const LAST_RETRY_MS = 10 * 60_000;

export interface CloserServices {
  contract: string;
  count: () => Promise<number>;
  rfq: (id: number) => Promise<Pick<RfqView, "phase" | "closesAt" | "drandRound">>;
  signature: (round: bigint) => Promise<Uint8Array>;
  relay: Relay;
  now?: () => number;
}

/**
 * Does for every RFQ what the contract lets anyone do: sends the drand signature that opens its bids as soon
 * as drand publishes it, and expires it when the buyer decided nothing in time, so deposits can go back.
 */
export class Closer {
  readonly #services: CloserServices;
  readonly #now: () => number;
  /** Undecided RFQs: when to look at them next and how long to wait after that. */
  readonly #waiting = new Map<number, { at: number; retry: number }>();
  #seen = 0;

  constructor(services: CloserServices) {
    this.#services = services;
    this.#now = services.now ?? Date.now;
  }

  /** Runs one round at a time until the process ends. */
  async run(): Promise<never> {
    for (;;) {
      await this.tick();
      await new Promise((resolve) => setTimeout(resolve, TICK_MS));
    }
  }

  async tick(): Promise<void> {
    try {
      const total = await this.#services.count();
      while (this.#seen < total) this.#waiting.set(++this.#seen, { at: this.#now(), retry: FIRST_RETRY_MS });
    } catch (error) {
      report("counting RFQs", error);
    }
    for (const [id, { at, retry }] of this.#waiting) {
      if (this.#now() < at) continue;
      this.#waiting.set(id, { at: this.#now() + retry, retry: Math.min(retry * 2, LAST_RETRY_MS) });
      await this.#advance(id).catch((error: unknown) => {
        report(`RFQ ${String(id)}`, error);
      });
    }
  }

  async #advance(id: number): Promise<void> {
    const rfq = await this.#services.rfq(id);
    const undecided = rfq.phase === "open" || rfq.phase === "opening" || rfq.phase === "closed";
    if (!undecided) {
      this.#waiting.delete(id);
      return;
    }
    const expires = awardEnds(rfq).getTime() + SETTLE_MS;
    const at = rfq.phase === "closed" ? expires : publishedAt(rfq.drandRound).getTime() + SETTLE_MS;
    if (this.#now() < at) {
      this.#waiting.set(id, { at, retry: FIRST_RETRY_MS });
    } else if (this.#now() < expires) {
      await this.#send("close", id, [xdr.ScVal.scvBytes(await this.#services.signature(rfq.drandRound))]);
    } else {
      await this.#send("expire", id, []);
    }
  }

  /** Anyone may make these calls, so they carry no signature; the next look at the RFQ confirms them. */
  async #send(method: "close" | "expire", id: number, args: xdr.ScVal[]): Promise<void> {
    const { body } = new Contract(this.#services.contract).call(method, nativeToScVal(BigInt(id), { type: "u64" }), ...args);
    if (body.type !== "invokeHostFunction") throw new Error("not a contract call");
    const { status } = await this.#services.relay.submit({ func: body.invokeHostFunctionOp.hostFunction.toXdr("base64"), auth: [] }, "own");
    console.log(`${method} RFQ ${String(id)}: ${status}`);
  }
}

function report(doing: string, error: unknown): void {
  console.error(`${doing}:`, error instanceof Error ? error.message : "unknown error");
}
