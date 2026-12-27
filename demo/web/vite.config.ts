import { fileURLToPath } from "node:url";
import { mergeConfig } from "vite";
import app from "../../apps/web/vite.config.ts";

/** The app's own configuration, on another port and with the way to the demo's server. */
export default mergeConfig(app, {
  publicDir: fileURLToPath(new URL("../../apps/web/public", import.meta.url)),
  server: {
    port: 5174,
    proxy: { "/demo": { target: process.env.DEMO_URL ?? "http://127.0.0.1:8788", changeOrigin: true } },
  },
});
