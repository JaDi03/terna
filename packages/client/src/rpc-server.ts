import { rpc } from "@stellar/stellar-sdk";
import type { Network } from "./network.ts";
import { failed, inOrder, nodesOf } from "./nodes.ts";

/** A node that takes a question and never answers counts as one that is down. */
const ANSWER_MS = 15_000;
/** The wait while there is another node to ask. */
const FIRST_ANSWER_MS = 5_000;
/** JSON-RPC's codes for a question that is wrong, whichever node gets it. Any other error is the node's fault. */
const WRONG_QUESTION = new Set<unknown>([-32600, -32602]);
/** How long a node counts as up to date after it said so. */
const HEALTHY_MS = 60_000;

type HttpAnswer<T> = Awaited<ReturnType<typeof rpc.Server.prototype.httpClient.post<T>>>;

interface Answer {
  result?: { status?: unknown };
  error?: { code?: unknown };
}

const isAnswer = (data: unknown): data is Answer => typeof data === "object" && data !== null && ("result" in data || "error" in data);
const isTaken = ({ result }: Answer) => result?.status === "PENDING" || result?.status === "DUPLICATE";

/** What each node last said about itself. */
const health = new Map<string, { at: number; fresh: Promise<boolean> }>();

/** Whether the node still follows the ledger. Its other answers do not tell when they are old. */
function isUpToDate(url: string, ask: (question: object) => Promise<{ data: unknown }>): Promise<boolean> {
  const last = health.get(url);
  if (last && Date.now() - last.at < HEALTHY_MS) return last.fresh;
  const fresh = ask({ jsonrpc: "2.0", id: 1, method: "getHealth" }).then(
    ({ data }) => isAnswer(data) && !data.error,
    () => false,
  );
  health.set(url, { at: Date.now(), fresh });
  void fresh.then((yes) => yes || health.delete(url));
  return fresh;
}

/** A client of the network that asks its other nodes when one does not answer. */
export function connect(network: Pick<Network, "rpcUrl"> & Partial<Pick<Network, "witnessUrls">>, timeout = ANSWER_MS): rpc.Server {
  const { rpcUrl, witnessUrls = [] } = network;
  const server = new rpc.Server(rpcUrl, { timeout, allowHttp: rpcUrl.startsWith("http://127.0.0.1") });
  const { httpClient } = server;
  // Some nodes let a browser send no header of their own, and the SDK adds two that only name itself
  const { headers } = httpClient.defaults;
  if (headers) for (const name of ["X-Client-Name", "X-Client-Version"]) Reflect.deleteProperty(headers, name);

  const post = httpClient.post.bind(httpClient);
  httpClient.post = async <T>(_url: string, question?: unknown) => {
    const nodes = inOrder([rpcUrl, ...witnessUrls], (url) => url);
    const sends = (question as { method?: unknown }).method === "sendTransaction";
    const errors: unknown[] = [];
    let old: HttpAnswer<T> | undefined;
    for (const [i, url] of nodes.entries()) {
      const wait = i < nodes.length - 1 ? Math.min(timeout, FIRST_ANSWER_MS) : timeout;
      try {
        const [answer, fresh] = await Promise.all([
          post<T>(url, question, { timeout: wait }),
          isUpToDate(url, (health) => post<unknown>(url, health, { timeout: wait })),
        ]);
        const data: unknown = answer.data;
        if (!isAnswer(data)) throw new Error("the node did not answer the question");
        if (data.error && !WRONG_QUESTION.has(data.error.code)) throw data.error as Error;
        if (!fresh) {
          old ??= answer;
          throw new Error("the node is not up to date");
        }
        // The node that failed may have sent it, and then this one refuses it for being there already
        if (sends && errors.length > 0 && !isTaken(data)) break;
        return answer;
      } catch (error) {
        failed(url);
        errors.push(error);
      }
    }
    // When the whole network stands still, what it said last can still be read, but one node alone is not believed
    if (old && !sends && witnessUrls.length > 0) return old;
    throw errors[0];
  };
  return server;
}

/** The first node that is up and up to date, for a client that only takes one. */
export async function liveNode(network: Pick<Network, "rpcUrl" | "witnessUrls">): Promise<string> {
  for (const node of nodesOf(network)) {
    try {
      await connect(node, FIRST_ANSWER_MS).getHealth();
      return node.rpcUrl;
    } catch {
      // The next one may be up
    }
  }
  return network.rpcUrl;
}
