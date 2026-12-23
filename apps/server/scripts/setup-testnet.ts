// Fills the two secrets the server needs on Testnet into .env, or into ENV_FILE, without printing them.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";

const envPath = process.env.ENV_FILE ?? fileURLToPath(new URL("../../../.env", import.meta.url));
const examplePath = fileURLToPath(new URL("../../../.env.example", import.meta.url));
let env = readFileSync(existsSync(envPath) ? envPath : examplePath, "utf8");

async function fill(name: string, create: () => Promise<string>): Promise<void> {
  if (new RegExp(`^${name}=\\S+`, "m").test(env)) {
    console.log(`${name}: already set, kept`);
    return;
  }
  const line = `${name}=${await create()}`;
  const empty = new RegExp(`^${name}=[^\\S\\n]*$`, "m");
  env = empty.test(env) ? env.replace(empty, () => line) : `${env.trimEnd()}\n${line}\n`;
  writeFileSync(envPath, env, { mode: 0o600 });
  console.log(`${name}: created`);
}

async function get(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${new URL(url).hostname} answered ${String(response.status)}`);
  return response;
}

await fill("SPONSOR_SECRET", async () => {
  const sponsor = Keypair.random();
  await get(`https://friendbot.stellar.org?addr=${sponsor.publicKey()}`);
  return sponsor.secret();
});
await fill("CHANNELS_API_KEY", async () => {
  const body: unknown = await (await get("https://channels.openzeppelin.com/testnet/gen")).json();
  if (typeof body === "object" && body && "apiKey" in body && typeof body.apiKey === "string") return body.apiKey;
  throw new Error("the relayer gave no key");
});
