import type { Network } from "./network.ts";

/** A node that just failed is asked last for this long, so that not every question waits for it. */
const REST_MS = 5 * 60_000;
const failures = new Map<string, number>();

export const failed = (url: string): void => void failures.set(url, Date.now());

/** The nodes in the order to ask them: as given, but those that failed lately at the end. */
export function inOrder<T>(nodes: T[], urlOf: (node: T) => string): T[] {
  const rests = (node: T) => Date.now() - (failures.get(urlOf(node)) ?? -Infinity) < REST_MS;
  return [...nodes.filter((node) => !rests(node)), ...nodes.filter(rests)];
}

/** The network as each of its nodes alone tells it. */
export const nodesOf = <N extends Pick<Network, "rpcUrl" | "witnessUrls">>(network: N): N[] =>
  inOrder(
    [network.rpcUrl, ...network.witnessUrls].map((rpcUrl) => ({ ...network, rpcUrl, witnessUrls: [] })),
    ({ rpcUrl }) => rpcUrl,
  );

/** Two Stellar nodes did not say the same, or no second one answered. */
export class WitnessError extends Error {
  constructor() {
    super("a second node did not confirm what the first one says");
  }
}

/** The answer of the first node that gives a whole one, for what makes no sense pieced together from several. */
export async function askOne<N, T>(nodes: N[], ask: (node: N) => Promise<T>): Promise<T> {
  const errors: unknown[] = [];
  for (const node of nodes) {
    try {
      return await ask(node);
    } catch (error) {
      errors.push(error);
    }
  }
  throw errors[0];
}

/** The answers of two different nodes. When one does not answer, the next one takes its place. */
export async function askTwo<N, T>(nodes: N[], ask: (node: N) => Promise<T>): Promise<[T, T]> {
  const left = [...nodes];
  const next = () => askOne(left.splice(0, 1), ask);
  const answer = async (): Promise<T> => {
    try {
      return await next();
    } catch (error) {
      if (left.length === 0) throw error;
      return answer();
    }
  };
  const [one, two] = await Promise.allSettled([answer(), answer()]);
  if (one.status === "fulfilled" && two.status === "fulfilled") return [one.value, two.value];
  if (one.status === "rejected" && two.status === "rejected") throw one.reason;
  throw new WitnessError();
}
