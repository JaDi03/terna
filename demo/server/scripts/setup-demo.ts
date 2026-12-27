// Fills demo/.env, or ENV_FILE, with new companies and an account with test USDC. It prints only public values.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Asset, BASE_FEE, Horizon, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { recoveryKeyOf, testnet } from "@terna/client";
import { COMPANIES, companyFrom } from "../src/companies.ts";

const HORIZON = "https://horizon-testnet.stellar.org";
const XLM_TO_SWAP = "1500";
/** The least USDC to take for it: a market that is far off is left alone. */
const LEAST_USDC = "500";

const envPath = process.env.ENV_FILE ?? fileURLToPath(new URL("../../.env", import.meta.url));
const examplePath = fileURLToPath(new URL("../../.env.example", import.meta.url));
let env = readFileSync(existsSync(envPath) ? envPath : examplePath, "utf8");

const valueOf = (name: string) => new RegExp(`^${name}=(\\S+)`, "m").exec(env)?.[1];

async function fill(name: string, create: () => Promise<string>): Promise<void> {
  if (valueOf(name)) {
    console.log(`${name}: already set, kept`);
    return;
  }
  const line = `${name}=${await create()}`;
  const empty = new RegExp(`^${name}=[^\\S\\n]*$`, "m");
  env = empty.test(env) ? env.replace(empty, () => line) : `${env.trimEnd()}\n${line}\n`;
  writeFileSync(envPath, env, { mode: 0o600 });
  console.log(`${name}: created`);
}

async function openTreasury(): Promise<string> {
  const treasury = Keypair.random();
  const response = await fetch(`https://friendbot.stellar.org?addr=${treasury.publicKey()}`);
  if (!response.ok) throw new Error(`friendbot answered ${String(response.status)}`);
  const horizon = new Horizon.Server(HORIZON);
  const usdc = new Asset(testnet.usdc.code, testnet.usdc.issuer);
  const transaction = new TransactionBuilder(await horizon.loadAccount(treasury.publicKey()), {
    fee: BASE_FEE,
    networkPassphrase: testnet.passphrase,
  })
    .addOperation(Operation.changeTrust({ asset: usdc }))
    .addOperation(
      Operation.pathPaymentStrictSend({
        sendAsset: Asset.native(),
        sendAmount: XLM_TO_SWAP,
        destination: treasury.publicKey(),
        destAsset: usdc,
        destMin: LEAST_USDC,
      }),
    )
    .setTimeout(60)
    .build();
  transaction.sign(treasury);
  await horizon.submitTransaction(transaction);
  return treasury.secret();
}

for (const { variable } of COMPANIES) {
  await fill(variable, () => recoveryKeyOf(crypto.getRandomValues(new Uint8Array(32))));
}
await fill("DEMO_TREASURY_SECRET", openTreasury);

console.log("\nApprove the suppliers on the contract with these IDs and names:");
for (const { variable, role, name } of COMPANIES) {
  const { id } = await companyFrom(role, name, valueOf(variable) ?? "");
  if (role === "supplier") console.log(`${id}  ${name}`);
}
if (!valueOf("AUDITOR_FILE")) console.log("\nThen set AUDITOR_FILE in the same file: the path of the contract's auditor.json.");
