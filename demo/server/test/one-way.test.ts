import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));

/** The code of Terna itself, without what it installs or builds. */
function* filesOf(folder: string): Generator<string> {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (["node_modules", "dist", "public", "build", "data"].includes(entry.name)) continue;
    const path = join(folder, entry.name);
    if (entry.isDirectory()) yield* filesOf(path);
    else if (/\.(ts|tsx|json|html|mjs)$/.test(entry.name)) yield path;
  }
}

it("nothing in Terna itself loads the demo", () => {
  const files = ["apps", "packages"].flatMap((folder) => [...filesOf(join(root, folder))]);
  expect(files.length).toBeGreaterThan(100);
  const loads = files.filter((path) => /@terna\/demo|\/demo\/|DEMO_MODE/.test(readFileSync(path, "utf8")));
  expect(loads).toEqual([]);
});
