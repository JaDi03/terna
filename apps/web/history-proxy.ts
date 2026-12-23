import type { ProxyOptions } from "vite";

const PATH = "^/bootnode/$";
const FORWARDED = new Set(["host", "connection", "content-type", "content-length", "transfer-encoding"]);

/** Lets the development server ask Terna's public server for the pool's old history, if it keeps the one of this pool. */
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
      configure: (proxy) => {
        proxy.on("proxyReq", (request) => {
          // Browsers share the cookies of localhost between every project on the computer
          for (const name of request.getHeaderNames()) if (!FORWARDED.has(name)) request.removeHeader(name);
        });
      },
    },
  };
}
