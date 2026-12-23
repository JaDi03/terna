import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const script = fileURLToPath(new URL("../scripts/auditor-keys.ts", import.meta.url));
let folder = "";
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "auditor-keys-"));
});
afterEach(() => {
  rmSync(folder, { recursive: true });
});

const run = (privateKey: string) => {
  writeFileSync(join(folder, "gvk-private.json"), JSON.stringify({ privateKey }));
  return new Promise<{ failed: boolean; out: string; err: string }>((done) => {
    execFile(process.execPath, [script, folder], (error, out, err) => {
      done({ failed: error !== null, out, err });
    });
  });
};

it("prints the same public keys on every run and never the private ones", async () => {
  const viewKey = `0x${"07".repeat(32)}`;
  const first = await run(viewKey);
  expect(first.out).toMatch(/^--auditor-identity [0-9a-f]{64}\n--auditor-enc-pk [0-9a-f]{64}\n$/);
  const { signingKey } = JSON.parse(readFileSync(join(folder, "auditor.json"), "utf8")) as { signingKey: string };
  const second = await run(viewKey);
  expect(second.out).toBe(first.out);
  for (const text of [first.out, first.err, second.err]) {
    expect(text).not.toContain(viewKey.slice(2));
    expect(text).not.toContain(signingKey);
  }
}, 20_000);

it("writes nothing when the view key is not valid", async () => {
  const badKey = "07".repeat(32);
  const { failed, err } = await run(badKey);
  expect(failed).toBe(true);
  expect(err).not.toContain(badKey);
  expect(existsSync(join(folder, "auditor.json"))).toBe(false);
}, 20_000);
