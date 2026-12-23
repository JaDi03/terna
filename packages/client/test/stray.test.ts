import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { fromHex } from "../src/hex.ts";
import { testnet } from "../src/network.ts";
import { straysIn } from "../src/stray.ts";

const token = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const { poolContract: pool, rfqContract: rfq } = testnet;
const supplier = "aa".repeat(32);
const tag = 99n;
const bidding = { token, pool, rfq, rfqId: 3, supplier, tag };

const event = (contractId: string, name: string, topics: xdr.ScVal[], value: xdr.ScVal) => ({
  contractId, topic: [xdr.ScVal.scvSymbol(name), ...topics], value,
});
const send = (to: string, amount: bigint) =>
  event(token, "transfer", [Address.fromString(pool).toScVal(), Address.fromString(to).toScVal()], nativeToScVal(amount, { type: "i128" }));
const note = (commitment: bigint) =>
  event(pool, "new_commitment_event", [nativeToScVal(commitment, { type: "u256" })], xdr.ScVal.scvVoid());
const bid = (id: number, who = supplier) =>
  event(rfq, "bid_submitted", [nativeToScVal(BigInt(id), { type: "u64" }), xdr.ScVal.scvBytes(fromHex(who))], xdr.ScVal.scvVoid());

describe("straysIn", () => {
  it("finds a deposit that came without its bid", () => {
    expect(straysIn([send(rfq, 50n), note(7n), note(tag)], bidding)).toEqual([{ changeNote: 7n, amount: 50n }]);
  });

  it("leaves the deposit of a bid alone", () => {
    expect(straysIn([send(rfq, 50n), note(7n), note(tag), bid(3)], bidding)).toEqual([]);
  });

  it("does not take the bid of someone else for its own", () => {
    const events = [send(rfq, 50n), note(7n), note(tag), bid(3, "bb".repeat(32)), bid(4)];
    expect(straysIn(events, bidding)).toEqual([{ changeNote: 7n, amount: 50n }]);
  });

  it("tells several withdrawals in one transaction apart", () => {
    const events = [send(rfq, 80n), note(1n), note(2n), send(rfq, 50n), note(7n), note(tag), send(rfq, 60n), note(8n), note(tag), bid(3)];
    expect(straysIn(events, bidding)).toEqual([{ changeNote: 7n, amount: 50n }]);
  });

  it("ignores a tag whose money went elsewhere or never moved", () => {
    expect(straysIn([send(pool, 50n), note(7n), note(tag)], bidding)).toEqual([]);
    expect(straysIn([send(rfq, 50n), note(1n), note(2n), note(7n), note(tag)], bidding)).toEqual([]);
    expect(straysIn([send(rfq, 50n), note(tag), note(7n)], bidding)).toEqual([]);
  });
});
