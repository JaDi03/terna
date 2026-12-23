import { rpc } from "@stellar/stellar-sdk";
import type { Network } from "@terna/client/network";

/** A node that takes a request and never answers must not stop what waits behind it. */
const ANSWER_MS = 15_000;

export const connect = (network: Pick<Network, "rpcUrl">, timeout = ANSWER_MS): rpc.Server =>
  new rpc.Server(network.rpcUrl, { timeout, allowHttp: network.rpcUrl.startsWith("http://127.0.0.1") });

/** `work`, or an error when it takes longer than `ms`. */
export async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("no answer in time"));
    }, ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
