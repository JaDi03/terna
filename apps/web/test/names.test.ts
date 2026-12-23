import { expect, it } from "vitest";
import { namesOf } from "../src/ui/names.ts";

const [a, b, c, unknown] = ["a".repeat(64), "b".repeat(64), "c".repeat(64), "d".repeat(64)] as const;

it("tells apart companies whose names look the same", () => {
  const name = namesOf(new Map([[a, "Acme"], [b, " ACME "], [c, "Borealis"]]));
  expect(namesOf(new Map([[a, "Caf\u00e9"], [b, "Cafe\u0301"]]))(b)).toContain("(bbbbbbbbbb…)");
  expect(name(a)).toBe("Acme (aaaaaaaaaa…)");
  expect(name(b)).toContain("(bbbbbbbbbb…)");
  expect(name(c)).toBe("Borealis");
  expect(name(unknown)).toBe("dddddddddd…");
});
