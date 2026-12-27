import { readFileSync } from "node:fs";
import { Keypair } from "@stellar/stellar-sdk";
import { auditorKeysFromFile, type Network, type SigningKeys } from "@terna/client";
import { COMPANIES, companyFrom, type DemoSet } from "./companies.ts";

const TESTNET = "Test SDF Network ; September 2015";

export interface DemoConfig {
  set: DemoSet;
  treasury: Keypair;
  auditor: SigningKeys;
}

/** Everything the demo needs, or an error that names what is wrong and never quotes a key. */
export async function readConfig(
  env: Record<string, string | undefined>,
  network: Network,
  readText: (path: string) => string = (path) => readFileSync(path, "utf8"),
): Promise<DemoConfig> {
  if (env.DEMO_MODE !== "1") throw new Error("The demo is off. Set DEMO_MODE=1 to run it.");
  if (network.passphrase !== TESTNET) throw new Error("The demo only runs on Stellar Testnet.");
  const required = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set. Run "pnpm setup:demo" once and fill in demo/.env.`);
    return value;
  };
  const read = async <T>(name: string, parse: (value: string) => T | Promise<T>): Promise<T> => {
    const value = required(name);
    try {
      return await parse(value);
    } catch {
      throw new Error(`${name} is not valid.`);
    }
  };
  const companies = await Promise.all(COMPANIES.map(({ variable, role, name }) => read(variable, (key) => companyFrom(role, name, key))));
  const buyer = companies.find(({ role }) => role === "buyer");
  if (!buyer || new Set(companies.map(({ id }) => id)).size !== companies.length) throw new Error("Each demo company needs its own key.");
  const treasury = await read("DEMO_TREASURY_SECRET", (secret) => Keypair.fromSecret(secret));
  const { viewKey, identity } = await read("AUDITOR_FILE", (path) => auditorKeysFromFile(network, readText(path)));
  if (!identity) throw new Error("AUDITOR_FILE has no signing key.");
  return { set: { buyer, suppliers: companies.filter(({ role }) => role === "supplier") }, treasury, auditor: { viewKey, identity } };
}
