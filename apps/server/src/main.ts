import { mkdirSync } from "node:fs";
import { getConnInfo } from "@hono/node-server/conninfo";
import { serve } from "@hono/node-server";
import { ChannelsClient } from "@openzeppelin/relayer-plugin-channels";
import { Keypair } from "@stellar/stellar-sdk";
import { closeSignature, connect, RfqReader } from "@terna/client";
import { testnet } from "@terna/client/network";
import { createApp } from "./app.ts";
import { EventArchive } from "./archive.ts";
import { cached } from "./cached.ts";
import { within } from "./chain.ts";
import { clientKey } from "./client-key.ts";
import { Closer } from "./closer.ts";
import { bootnodeAt } from "./history.ts";
import { DailyLimits } from "./limits.ts";
import { ChannelsRelay } from "./relay.ts";
import { SponsorRelay } from "./sponsor-relay.ts";
import { StellarSponsor } from "./sponsor.ts";
import { Store } from "./store.ts";

function required(name: string): string {
  const value = process.env[name];
  if (value) return value;
  console.error(`${name} is not set. Run "pnpm setup:testnet" once, then start again.`);
  process.exit(1);
}

const dataDir = process.env.DATA_DIR ?? "data";
mkdirSync(dataDir, { recursive: true });

const sponsorKeypair = Keypair.fromSecret(required("SPONSOR_SECRET"));
const sponsor = new StellarSponsor(testnet, sponsorKeypair);
const channels = new ChannelsClient({
  baseUrl: "https://channels.openzeppelin.com/testnet",
  apiKey: required("CHANNELS_API_KEY"),
  timeout: 45_000,
});
const relay = new ChannelsRelay(channels, new SponsorRelay(testnet, sponsorKeypair, sponsor));
const reader = new RfqReader(testnet);
const chain = connect(testnet);

const store = new Store(`${dataDir}/terna.db`);

const app = createApp({
  contract: testnet.rfqContract,
  pool: testnet.poolContract,
  usdc: testnet.usdcContract,
  passphrase: testnet.passphrase,
  store,
  limits: new DailyLimits(),
  sponsor,
  relay,
  auditorIdentity: testnet.auditorIdentity,
  approvedSuppliers: cached(() => reader.approvedSuppliers(), 30_000),
  latestLedger: cached(async () => (await chain.getLatestLedger()).sequence, 5_000),
  hasBids: async (id) => (await reader.rfq(id)).bidCount > 0,
  history: process.env.BOOTNODE_URL ? bootnodeAt(process.env.BOOTNODE_URL) : null,
  clientAddress: (c) => {
    // Only a proxy of ours may say who the client is; it adds its own entry last
    const forwarded = process.env.TRUST_PROXY === "1" ? c.req.header("x-forwarded-for")?.split(",").at(-1) : undefined;
    return clientKey(forwarded?.trim() ?? getConnInfo(c).remote.address ?? "unknown");
  },
});

serve({ fetch: app.fetch, hostname: process.env.HOST ?? "127.0.0.1", port: Number(process.env.PORT ?? 8787) }, (info) => {
  console.log(`Terna server on http://${info.address}:${String(info.port)}`);
});

void new Closer({
  contract: testnet.rfqContract,
  count: () => reader.count(),
  rfq: (id) => reader.rfq(id),
  signature: (round) => within(closeSignature(round), 30_000),
  relay,
}).run();

void new EventArchive(testnet.rfqContract, store, chain).run();
