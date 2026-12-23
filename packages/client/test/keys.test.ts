import { describe, expect, it } from "vitest";
import { toHex } from "../src/hex.ts";
import { companyId, deriveCompanyKeys } from "../src/keys.ts";

const secret = new Uint8Array(32).fill(7);

describe("deriveCompanyKeys", () => {
  it("gives the same keys on every sign-in, today and after any release", async () => {
    const keys = await deriveCompanyKeys(secret);
    expect({
      id: companyId(keys),
      account: keys.account.publicKey(),
      encryption: toHex(keys.encryptionSeed),
      storage: toHex(keys.storageKey),
      throwaway: (await keys.throwawayAccount("bid", "1")).publicKey(),
    }).toMatchInlineSnapshot(`
      {
        "account": "GC5HYDHJE46MC4FIXUAL4UYDVZC7WRT7CVZAP7HGY4YQVAAIY4M7KAB4",
        "encryption": "e322b727e1af93d1adf828e49020e7b0c77ae82223a8664f17cfd066c109177c",
        "id": "f92339e738ccabc506b8bef6fc66d1a6086078c29de94804b38868d40ebd8fa7",
        "storage": "7bc4fa00ae7062445f5211b4ae44efb26bbb6c4a6f6628234487ebfa7ed0f4b8",
        "throwaway": "GDHQS5BASVHJ5A2UR7CROEGEDBI7CT6TAUVV3SQQ6B42JMKA6PPG6HIM",
      }
    `);
  });

  it("never reuses a key for two purposes, companies or RFQs", async () => {
    const [main, other] = await Promise.all([deriveCompanyKeys(secret), deriveCompanyKeys(secret, "supplier-1")]);
    const all = await Promise.all(
      [main, other].map(async (keys) => [
        companyId(keys),
        toHex(keys.account.rawPublicKey()),
        toHex(keys.encryptionSeed),
        toHex(keys.storageKey),
        ...(await Promise.all([
          keys.throwawayAccount("bid", "1"),
          keys.throwawayAccount("bid", "11"),
          keys.throwawayAccount("buy", "1"),
        ]).then((accounts) => accounts.map((account) => account.publicKey()))),
      ]),
    );
    expect(new Set(all.flat()).size).toBe(14);
  });

  it("refuses a secret of the wrong size", async () => {
    await expect(deriveCompanyKeys(new Uint8Array(16))).rejects.toThrow("32 bytes");
  });
});
