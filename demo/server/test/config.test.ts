import { Keypair } from "@stellar/stellar-sdk";
import { auditorEncryptionSeed, encryptionKeyOf, recoveryKeyOf, testnet } from "@terna/client";
import { beforeAll, expect, it } from "vitest";
import { readConfig } from "../src/config.ts";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const key = () => recoveryKeyOf(crypto.getRandomValues(new Uint8Array(32)));
const signing = Keypair.random();
const treasury = Keypair.random();
const viewKey = `0x${hex(crypto.getRandomValues(new Uint8Array(32)))}`;
const file = JSON.stringify({ viewKey, signingKey: signing.secret() });

let network: typeof testnet;
let env: Record<string, string>;

beforeAll(async () => {
  const auditorEncryptionKey = await encryptionKeyOf(await auditorEncryptionSeed(viewKey));
  network = { ...testnet, auditorIdentity: hex(signing.rawPublicKey()), auditorEncryptionKey };
  env = {
    DEMO_MODE: "1",
    DEMO_BUYER_KEY: await key(),
    DEMO_SUPPLIER_1_KEY: await key(),
    DEMO_SUPPLIER_2_KEY: await key(),
    DEMO_TREASURY_SECRET: treasury.secret(),
    AUDITOR_FILE: "auditor.json",
  };
});

const read = (changes: Record<string, string | undefined> = {}, text = file, on = network) =>
  readConfig({ ...env, ...changes }, on, () => text);

it("reads the companies, the treasury and the auditor", async () => {
  const { set, treasury: found, auditor } = await read();
  expect(set.buyer.name).toBe("Tour Buyer");
  expect(set.suppliers.map(({ name }) => name)).toEqual(["Tour Supplier 1", "Tour Supplier 2"]);
  expect(found.publicKey()).toBe(treasury.publicKey());
  expect(auditor.identity.publicKey()).toBe(signing.publicKey());
});

it("does not start unless DEMO_MODE is 1, nor outside Testnet", async () => {
  for (const mode of [undefined, "", "0", "true"]) await expect(read({ DEMO_MODE: mode })).rejects.toThrow("The demo is off");
  const mainnet = { ...network, passphrase: "Public Global Stellar Network ; September 2015" };
  await expect(read({}, file, mainnet)).rejects.toThrow("only runs on Stellar Testnet");
});

it("does not start without its keys, or with one that is wrong or repeated, and never quotes it", async () => {
  await expect(read({ DEMO_BUYER_KEY: "" })).rejects.toThrow("DEMO_BUYER_KEY is not set");
  await expect(read({ DEMO_SUPPLIER_2_KEY: env.DEMO_SUPPLIER_1_KEY })).rejects.toThrow("its own key");
  const wrong = `${treasury.secret().slice(0, -1)}1`;
  const error: unknown = await read({ DEMO_TREASURY_SECRET: wrong }).catch((reason: unknown) => reason);
  expect(String(error)).toBe("Error: DEMO_TREASURY_SECRET is not valid.");
  const unreadable: unknown = await read({}, `${file}x`).catch((reason: unknown) => reason);
  expect(String(unreadable)).toBe("Error: AUDITOR_FILE is not valid.");
  await expect(read({}, JSON.stringify({ viewKey }))).rejects.toThrow("no signing key");
  await expect(read({}, JSON.stringify({ viewKey, signingKey: Keypair.random().secret() }))).rejects.toThrow("not valid");
});
