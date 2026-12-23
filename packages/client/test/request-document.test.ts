import { Account, Asset, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { openRequest, sealRequest } from "../src/request-document.ts";
import { encryptionKeyOf, open, seal } from "../src/sealed-box.ts";
import { isAccountOpening } from "../src/server.ts";

const seed = () => crypto.getRandomValues(new Uint8Array(32));
const document = { title: "Rack PDUs", quantity: "12", specifications: "Metered, ünïcode", delivery: "Lima" };

describe("request documents", () => {
  it("opens for every reader and for nobody else", async () => {
    const readers = [seed(), seed(), seed()];
    const { body, hash } = await sealRequest(document, await Promise.all(readers.map(encryptionKeyOf)));
    for (const reader of readers) expect(await openRequest(body, hash, reader)).toEqual(document);
    expect(await openRequest(body, hash, seed())).toBeNull();
    expect(new TextDecoder().decode(body)).not.toContain("Rack");
  });

  it("refuses a document the contract does not name", async () => {
    const reader = seed();
    const { body } = await sealRequest(document, [await encryptionKeyOf(reader)]);
    await expect(openRequest(body, "00".repeat(32), reader)).rejects.toThrow("not the request");
  });
});

describe("sealed box", () => {
  it("does not open if any byte changed, or for another purpose", async () => {
    const reader = seed();
    const box = await seal(new Uint8Array([1, 2, 3]), [await encryptionKeyOf(reader)], "a");
    await expect(open(box, reader, "b")).rejects.toThrow();
    for (const at of [1, 40, 90, 140, box.length - 1]) {
      const altered = box.slice();
      altered[at] = (altered[at] ?? 0) ^ 1;
      // A changed reader key leaves this company out; any other change breaks the seal
      await expect(open(altered, reader, "a").then((message) => message ?? Promise.reject(new Error()))).rejects.toThrow();
    }
  });
});

describe("isAccountOpening", () => {
  const sponsor = Keypair.random().publicKey();
  const account = Keypair.random().publicKey();
  const build = (source: string, destination: string, extra = false, payer?: string) => {
    const builder = new TransactionBuilder(new Account(source, "1"), { fee: "100", networkPassphrase: "test" })
      .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: account, ...(payer && { source: payer }) }))
      .addOperation(Operation.createAccount({ destination, startingBalance: "0", ...(payer && { source: payer }) }))
      .addOperation(Operation.endSponsoringFutureReserves({ source: account }));
    if (extra) builder.addOperation(Operation.accountMerge({ destination: sponsor, source: account }));
    return builder.setTimeout(60).build();
  };

  it("accepts only the opening of this account", () => {
    expect(isAccountOpening(build(sponsor, account), account)).toBe(true);
    expect(isAccountOpening(build(sponsor, account, true), account)).toBe(false);
    expect(isAccountOpening(build(account, account), account)).toBe(false);
    expect(isAccountOpening(build(sponsor, sponsor), account)).toBe(false);
    const sender = Keypair.random().publicKey();
    expect(isAccountOpening(build(sender, account, false, sponsor), account)).toBe(true);
    expect(isAccountOpening(build(sender, account, false, account), account)).toBe(false);
  });

  it("lets the account accept USDC only when asked, and no other token", () => {
    const usdc = { code: "USDC", issuer: Keypair.random().publicKey() };
    const trust = (asset: Asset, create: boolean, times = 1) => {
      const builder = new TransactionBuilder(new Account(sponsor, "1"), { fee: "100", networkPassphrase: "test" });
      builder.addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: account }));
      if (create) builder.addOperation(Operation.createAccount({ destination: account, startingBalance: "0" }));
      for (let i = 0; i < times; i++) builder.addOperation(Operation.changeTrust({ source: account, asset }));
      builder.addOperation(Operation.endSponsoringFutureReserves({ source: account }));
      return builder.setTimeout(60).build();
    };
    const asset = new Asset(usdc.code, usdc.issuer);
    expect(isAccountOpening(trust(asset, true), account, usdc)).toBe(true);
    expect(isAccountOpening(trust(asset, false), account, usdc)).toBe(true);
    expect(isAccountOpening(trust(asset, true), account)).toBe(false);
    expect(isAccountOpening(trust(asset, true, 2), account, usdc)).toBe(false);
    expect(isAccountOpening(trust(new Asset("USDC", sponsor), true), account, usdc)).toBe(false);
  });
});
