import { fileURLToPath } from "node:url";
import { mergeConfig } from "vite";
import app from "../../apps/web/vite.config.ts";
import hosted from "../../deployments/testnet/demo.json" with { type: "json" };
import rfq from "../../deployments/testnet/rfq.json" with { type: "json" };
import { demoProxy, demoServer } from "./demo-proxy.ts";

/** The app's own configuration, on another port and with the way to the demo's server. */
export default mergeConfig(app, {
  publicDir: fileURLToPath(new URL("../../apps/web/public", import.meta.url)),
  server: {
    port: 5174,
    proxy: demoProxy(demoServer(hosted, rfq.contractId, process.env.DEMO_URL)),
  },
});
