import type { ProxyOptions } from "vite";
import { forwardOnly } from "../../apps/web/history-proxy.ts";

const LOCAL = "http://127.0.0.1:8788";

/** Where the tour borrows its companies: the address in `DEMO_URL`, the public demo of this contract, or a server on this computer. */
export const demoServer = (hosted: { server: string; contract: string }, contract: string, url = ""): string =>
  url || (hosted.contract === contract ? hosted.server : LOCAL);

export const demoProxy = (target: string): Record<string, ProxyOptions> => ({
  "/demo": { target, changeOrigin: true, configure: forwardOnly("authorization") },
});
