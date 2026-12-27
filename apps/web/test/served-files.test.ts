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

/** The pool's circuit, and the one the SDK prepares for every company. */
it.each(["policy_tx_2_2_gvk_T", "keyOwnership"])("serves the files of %s that the SDK checks", (name) => {
  const files = { r1cs: ".r1cs", "graph.bin": ".graph.bin", "proving_key.bin": "_proving_key.bin" };
  for (const [entry, ending] of Object.entries(files)) {
    const bytes = readFileSync(new URL(name + ending, circuits));
    expect(createHash("sha256").update(bytes).digest("hex"), name + ending).toBe(lock[name]?.[entry]);
  }
});
