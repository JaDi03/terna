import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const circuits = new URL("../public/spp/dist/circuits/", import.meta.url);
const lock = JSON.parse(readFileSync(new URL("circuits.json", circuits), "utf8")) as Record<string, Record<string, string>>;

const served = (path: string) => readFileSync(new URL(`../public/${path}`, import.meta.url), "utf8");

it("says which third-party files were changed, and under which license each folder is", () => {
  expect(served("spp/js/index.js")).toMatch(/^\/\/ Modified by Terna/);
  expect(served("spp/NOTICE.txt")).toContain("Terna changed it");
  expect(served("spp/dist/LICENSE.txt")).toContain("Apache License");
  expect(served("award/NOTICE.txt")).toContain("GNU Lesser General Public License 3.0");
  for (const [, license] of served("award/NOTICE.txt").matchAll(/: \.\.\/(\S+)/g)) expect(served(license ?? "").length).toBeGreaterThan(1000);
});

it("gives language models the deployed contracts, commands that exist and links to files of this repository", () => {
  const root = new URL("../../../", import.meta.url);
  const text = served("llms.txt");
  const read = (path: string) => readFileSync(new URL(path, root), "utf8");
  const rfq = JSON.parse(read("deployments/testnet/rfq.json")) as {
    contractId: string;
    wasmSha256: string;
    config: { pool: string; token: string; award_verifier: string };
  };
  const { pool, token, award_verifier } = rfq.config;
  expect(new Set(text.match(/\bC[A-Z2-7]{55}\b/g))).toEqual(new Set([rfq.contractId, award_verifier, pool, token]));
  const labels = { "Purchase contract": rfq.contractId, "Verifier of the award proof": award_verifier, "Private USDC pool": pool, "USDC on Testnet": token };
  for (const [label, id] of Object.entries(labels)) expect(text).toMatch(new RegExp(`^- ${label}.*: \`${id}\`$`, "m"));
  // The other hashes are transactions, inside their links
  expect(text.match(/(?<!\/tx\/)\b[0-9a-f]{64}\b/g)).toEqual([rfq.wasmSha256]);

  // The version published in Stellar Registry is the one of the crate
  const [, name = "", version = ""] = /name = "(.+)"\r?\nversion = "(.+)"/.exec(read("contracts/terna-rfq/Cargo.toml")) ?? [];
  const readme = read("README.md");
  expect(text).toContain(`\`unverified/${name}\`, version \`${version}\``);
  expect(readme).toContain(`\`unverified/${name}\` ${version} `);
  for (const page of [text, readme]) expect(page).toContain("the build is not attested");

  const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
  const commands = [...text.matchAll(/^pnpm (?!install)(\S+)$/gm)].map(([, name]) => name);
  const checks = ["lint", "typecheck", "test:client", "test:server", "test:web", "test:demo", "build", "build:demo"];
  expect(commands).toEqual(["verify", ...checks, "setup:testnet", "demo"]);
  expect(Object.keys(scripts)).toEqual(expect.arrayContaining([...commands, "test:circuits", "test:scripts"]));
  expect(text).toContain(`\n${scripts["test:contracts"] ?? "missing"}\n`);

  const errors = read("contracts/terna-rfq/src/errors.rs");
  const refusals = [...text.matchAll(/^- `(\w+)`: /gm)].map(([, name]) => name);
  expect(refusals).toEqual(["TooEarly", "InvalidAwardProof", "WrongPaymentNote"]);
  for (const name of refusals) expect(errors).toMatch(new RegExp(`\\b${name ?? ""} = \\d+`));

  const files = [...text.matchAll(/blob\/main\/([^)]+)\)/g)].map(([, path]) => path ?? "");
  expect(files).toHaveLength(11);
  for (const path of files) expect(read(path).length, path).toBeGreaterThan(100);
});

/** The pool's circuit, and the one the SDK prepares for every company. */
it.each(["policy_tx_2_2_gvk_T", "keyOwnership"])("serves the files of %s that the SDK checks", (name) => {
  const files = { r1cs: ".r1cs", "graph.bin": ".graph.bin", "proving_key.bin": "_proving_key.bin" };
  for (const [entry, ending] of Object.entries(files)) {
    const bytes = readFileSync(new URL(name + ending, circuits));
    expect(createHash("sha256").update(bytes).digest("hex"), name + ending).toBe(lock[name]?.[entry]);
  }
});
