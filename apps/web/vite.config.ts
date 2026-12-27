import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import bootnode from "../../deployments/testnet/bootnode.json" with { type: "json" };
import rfq from "../../deployments/testnet/rfq.json" with { type: "json" };
import { historyProxy } from "./history-proxy.ts";

// The multithreaded prover needs a cross-origin isolated page
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    headers: isolation,
    // The first one that fits the address is used
    proxy: { ...historyProxy(bootnode, rfq.config.pool), "/api": "http://127.0.0.1:8787" },
  },
  preview: { headers: isolation },
});
