// Writes the auditor's file, auditor.json, next to its gvk-private.json, and prints the public keys the
// RFQ contract is deployed with. The private ones are never printed.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { auditorEncryptionSeed } from "../src/auditor-key.ts";
import { encryptionKeyOf } from "../src/sealed-box.ts";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** The error of a bad file could quote it, so it is left out. */
function read(path: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return fail(`${path} could not be read.`);
  }
}

const [given] = process.argv.slice(2);
if (!given) fail("Usage: pnpm auditor-keys <folder with gvk-private.json>");
// pnpm runs this from the package; the folder is the one the person typed
const folder = resolve(process.env.INIT_CWD ?? ".", given);
for (let parent = folder; ; parent = dirname(parent)) {
  if (existsSync(join(parent, ".git"))) fail("That folder is inside a git repository. Keep the auditor's keys outside.");
  if (parent === dirname(parent)) break;
}

const viewKey = read(join(folder, "gvk-private.json")).privateKey;
if (typeof viewKey !== "string") fail("gvk-private.json has no privateKey.");
let encryptionKey: string;
try {
  encryptionKey = await encryptionKeyOf(await auditorEncryptionSeed(viewKey));
} catch {
  fail("gvk-private.json has no valid privateKey.");
}
const path = join(folder, "auditor.json");
if (existsSync(path)) {
  console.error(`${path} already exists: kept as it is.`);
} else {
  const file = { viewKey, signingKey: Keypair.random().secret() };
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  console.error(`${path} created. Back it up somewhere private: it cannot be recovered.`);
}
const saved = read(path);
if (saved.viewKey !== viewKey) fail("auditor.json belongs to another gvk-private.json.");
let identity: Keypair;
try {
  identity = Keypair.fromSecret(String(saved.signingKey));
} catch {
  fail("auditor.json has no valid signingKey.");
}
console.log(`--auditor-identity ${Buffer.from(identity.rawPublicKey()).toString("hex")}`);
console.log(`--auditor-enc-pk ${encryptionKey}`);
