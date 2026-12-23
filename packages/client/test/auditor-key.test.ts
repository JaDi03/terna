import { describe, expect, it } from "vitest";
import { auditorEncryptionSeed } from "../src/auditor-key.ts";
import { encryptionKeyOf, open, seal } from "../src/sealed-box.ts";

const viewKey = `0x${"0a".repeat(32)}`;

describe("auditorEncryptionSeed", () => {
  it("gives the same public key today and after any release", async () => {
    expect(await encryptionKeyOf(await auditorEncryptionSeed(viewKey))).toMatchInlineSnapshot(`"3d728038e0ea0b519810958e9f5a26458611a76d86a94d9184d7498c7e825909"`);
  });

  it("reads the same key whatever the case it is written in", async () => {
    const upper = `0x${viewKey.slice(2).toUpperCase()}`;
    expect(await auditorEncryptionSeed(upper)).toEqual(await auditorEncryptionSeed(viewKey));
  });

  it("opens what is sealed to its public key, and another view key does not", async () => {
    const seed = await auditorEncryptionSeed(viewKey);
    const box = await seal(new Uint8Array([1, 2, 3]), [await encryptionKeyOf(seed)], "test");
    expect(await open(box, seed, "test")).toEqual(new Uint8Array([1, 2, 3]));
    expect(await open(box, await auditorEncryptionSeed(`0x${"0b".repeat(32)}`), "test")).toBeNull();
  });

  it.each(["", "0x", "0a".repeat(32), `0x${"0a".repeat(31)}`, `0x${"zz".repeat(32)}`, `${viewKey}\n`])(
    "refuses a key that is not one: %j",
    async (key) => {
      await expect(auditorEncryptionSeed(key)).rejects.toThrow("64 hexadecimal");
    },
  );
});
