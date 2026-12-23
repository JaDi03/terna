import { rpc } from "@stellar/stellar-sdk";
import type { Network } from "./network.ts";

/** A node that takes a question and never answers counts as one that is down. */
const ANSWER_MS = 15_000;

export function connect(network: Pick<Network, "rpcUrl">): rpc.Server {
  const server = new rpc.Server(network.rpcUrl, { timeout: ANSWER_MS });
  // Some nodes let a browser send no header of their own, and the SDK adds two that only name itself
  const { headers } = server.httpClient.defaults;
  if (headers) for (const name of ["X-Client-Name", "X-Client-Version"]) Reflect.deleteProperty(headers, name);
  return server;
}
