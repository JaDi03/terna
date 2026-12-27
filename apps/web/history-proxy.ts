import type { ProxyOptions } from "vite";

/** The pool's history from the bootnode, and the events of both contracts from Terna's server. */
const PATH = "^/(bootnode/|api/events(\\?.*)?)$";
const FORWARDED = ["host", "connection", "content-type", "content-length", "transfer-encoding"];

/** Sends another server only what it needs. Browsers share the cookies of localhost between every project on the computer. */
export const forwardOnly = (...more: string[]): NonNullable<ProxyOptions["configure"]> => {
  const names = new Set([...FORWARDED, ...more]);
  return (proxy) => {
    proxy.on("proxyReq", (request) => {
      for (const name of request.getHeaderNames()) if (!names.has(name)) request.removeHeader(name);
    });
  };
};

/** Lets the development server ask Terna's public server for old history, if it keeps the one of this pool. */
export function historyProxy(bootnode: { server: string; pool: string }, pool: string): Record<string, ProxyOptions> {
  if (bootnode.pool !== pool) {
    console.warn("deployments/testnet/bootnode.json is for another pool: this app cannot read history the public nodes no longer have.");
    return {};
  }
  return {
    [PATH]: {
      target: bootnode.server,
      changeOrigin: true,
      proxyTimeout: 20_000,
      configure: forwardOnly(),
    },
  };
}
