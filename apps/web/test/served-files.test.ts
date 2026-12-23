import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const circuits = new URL("../public/spp/dist/circuits/", import.meta.url);
const lock = JSON.parse(readFileSync(new URL("circuits.json", circuits), "utf8")) as Record<string, Record<string, string>>;

/** The pool's circuit, and the one the SDK prepares for every company. */
it.each(["policy_tx_2_2_gvk_T", "keyOwnership"])("serves the files of %s that the SDK checks", (name) => {
  const files = { r1cs: ".r1cs", "graph.bin": ".graph.bin", "proving_key.bin": "_proving_key.bin" };
  for (const [entry, ending] of Object.entries(files)) {
    const bytes = readFileSync(new URL(name + ending, circuits));
    expect(createHash("sha256").update(bytes).digest("hex"), name + ending).toBe(lock[name]?.[entry]);
  }
});
