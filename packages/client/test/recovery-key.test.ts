import { expect, it } from "vitest";
import { companyId, deriveCompanyKeys } from "../src/keys.ts";
import { readRecoveryKey, recoveryKeyOf } from "../src/recovery-key.ts";

const secret = Uint8Array.from({ length: 32 }, (_, i) => i * 7);

it("is the same text today and after any release", async () => {
  expect(await recoveryKeyOf(new Uint8Array(32).fill(10))).toMatchInlineSnapshot(`"terna-recovery-v1:0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a:0af8cb6d"`);
});

it("opens the same company as the passkey, from the text or from the whole file", async () => {
  const key = await recoveryKeyOf(secret);
  const id = companyId(await deriveCompanyKeys(secret));
  for (const text of [key, `  ${key}\n`, key.toUpperCase(), `Keep this safe.\r\n\r\n${key}\r\nMore text.`]) {
    expect(companyId(await deriveCompanyKeys(await readRecoveryKey(text)))).toBe(id);
  }
});

it("refuses a key with any character wrong, missing or added", async () => {
  const key = await recoveryKeyOf(secret);
  const start = key.indexOf(":") + 1;
  for (let i = start; i < key.length; i++) {
    const wrong = key[i] === "0" ? "1" : "0";
    if (key[i] !== ":") await expect(readRecoveryKey(key.slice(0, i) + wrong + key.slice(i + 1))).rejects.toThrow("mistyped");
    await expect(readRecoveryKey(key.slice(0, i) + key.slice(i + 1))).rejects.toThrow("mistyped");
  }
  for (const text of [`${key}0`, `${key}z`, key.slice(0, 40)]) await expect(readRecoveryKey(text)).rejects.toThrow("mistyped");
});

it("says when it is something else", async () => {
  for (const text of ["", "ab".repeat(32), "SOME OTHER TEXT"]) await expect(readRecoveryKey(text)).rejects.toThrow("not-a-key");
});
