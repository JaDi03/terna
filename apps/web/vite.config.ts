import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The multithreaded prover needs a cross-origin isolated page
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true, headers: isolation, proxy: { "/api": "http://127.0.0.1:8787" } },
  preview: { headers: isolation },
});
