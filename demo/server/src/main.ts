import { mkdirSync } from "node:fs";
import { serve } from "@hono/node-server";
import { AuditSigner, RfqReader, TernaServer, testnet } from "@terna/client";
import { clientAddress } from "@terna/server/client-key";
import { DailyLimits } from "@terna/server/limits";
import { createDemo } from "./app.ts";
import { readConfig, type DemoConfig } from "./config.ts";
import { DemoDesk } from "./desk.ts";
import { Lending } from "./lending.ts";
import { StellarTreasury } from "./treasury.ts";

let config: DemoConfig;
try {
  config = await readConfig(process.env, testnet);
} catch (error) {
  console.error(error instanceof Error ? error.message : "The demo could not start.");
  process.exit(1);
}

const dataDir = process.env.DATA_DIR ?? "data";
mkdirSync(dataDir, { recursive: true });

const { set, treasury, auditor } = config;
const archiveUrl = process.env.TERNA_URL ?? "http://127.0.0.1:8787";
const network = { ...testnet, archiveUrl };
const reader = new RfqReader(network);
// The auditor's signatures go out through Terna's own server, which pays their network fee
const signer = new AuditSigner(network, reader, new TernaServer(network, archiveUrl));

const app = createDemo({
  set,
  lending: new Lending(`${dataDir}/demo.db`),
  limits: new DailyLimits(),
  desk: new DemoDesk(reader, set, auditor, signer),
  treasury: new StellarTreasury(testnet, treasury),
  clientAddress,
});

serve({ fetch: app.fetch, hostname: process.env.HOST ?? "127.0.0.1", port: Number(process.env.PORT ?? 8788) }, (info) => {
  console.log(`Terna demo server on http://${info.address}:${String(info.port)}`);
});
