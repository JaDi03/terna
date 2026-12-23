import { expect, it } from "vitest";
import { bondTagNote } from "../src/bond-tag.ts";
import { noteCommitment } from "../src/poseidon2.ts";

// contracts/terna-rfq/src/test.rs checks that the contract gets the same value
it("tags a bond with the note the contract asks for", async () => {
  const contract = "CCQFVTXHRNU3DLZWVTR246FLEQPE3OM3MT3LXUVSV6M3EXAPMZ5X3WKA";
  const { amount, noteKey, blinding } = await bondTagNote(contract, 7, "05".repeat(32));
  expect(amount).toBe(0n);
  expect(noteCommitment(amount, noteKey, blinding)).toBe(0x1f68b302700756b8218fdbd9b004ad7918198d4aba638ecaa39fcbd95fd14d7en);
});
