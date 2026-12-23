import { describe, expect, it } from "vitest";
import { formatUsdc, parseUsdc } from "../src/money.ts";
import { phaseOf } from "../src/rfq.ts";

const close = new Date("2026-12-21T12:00:00Z");
const at = (iso: string) => new Date(iso);

describe("phaseOf", () => {
  it("stops being open at the exact close second", () => {
    expect(phaseOf("Open", close, at("2026-12-21T11:59:59Z"))).toBe("open");
    expect(phaseOf("Open", close, close)).toBe("opening");
  });

  it("follows the contract once it leaves Open", () => {
    expect(phaseOf("Paid", close, at("2026-12-21T11:00:00Z"))).toBe("paid");
    expect(phaseOf("Cancelled", close, close)).toBe("cancelled");
  });
});

describe("formatUsdc", () => {
  it("keeps every decimal that carries money", () => {
    expect(formatUsdc(10_000_000n)).toBe("1.00");
    expect(formatUsdc(100_000_000_000n)).toBe("10,000.00");
    expect(formatUsdc(1n)).toBe("0.0000001");
    expect(formatUsdc(15_000_000n)).toBe("1.50");
  });
});

describe("parseUsdc", () => {
  it("reads what people type and refuses what is not an exact amount", () => {
    expect(parseUsdc("1")).toBe(10_000_000n);
    expect(parseUsdc(" 10000.0000001 ")).toBe(100_000_000_001n);
    for (const text of ["", "-1", "1,5", "1.00000001", "1e3", "0x10", "."]) expect(parseUsdc(text)).toBeNull();
  });
});
