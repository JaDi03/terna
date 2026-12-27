import { describe, expect, it } from "vitest";
import { standOf, type Fact, type Stand } from "../src/progress.ts";

const NOW = 1_000_000;
const [one, two] = ["aa".repeat(32), "bb".repeat(32)] as const;
const fact = (kind: Fact["kind"], supplier: string | null = null): Fact => ({ kind, supplier, transaction: kind });
const stand = (facts: Fact[], left = 120_000): Stand => standOf({ closesAt: NOW + left }, facts, [one, two], NOW);

const created = [fact("created")];
const quoted = [...created, fact("quoted", one), fact("quoted", two)];
const opened = [...quoted, fact("opened")];
const paid = [...opened, fact("awarded"), fact("paid")];

describe("where the tour stands", () => {
  it("goes one step further with each thing the contract announces", () => {
    expect(standOf(null, [], [one, two], NOW)).toBe("create");
    expect(stand(created)).toBe("quote");
    expect(stand([...created, fact("quoted", two)])).toBe("quote");
    expect(stand(quoted)).toBe("wait");
    expect(stand(quoted, -20_000)).toBe("wait");
    expect(stand(opened, -40_000)).toBe("award");
    expect(stand([...opened, fact("awarded")], -40_000)).toBe("pay");
    expect(stand(paid, -40_000)).toBe("audit");
    expect(stand([...paid, fact("signed")], -40_000)).toBe("deposits");
    expect(stand([...paid, fact("signed"), fact("refunded", one)], -40_000)).toBe("deposits");
    expect(stand([...paid, fact("signed"), fact("refunded", one), fact("refunded", two)], -40_000)).toBe("done");
  });

  it("does not start a quote that cannot get in on time", () => {
    expect(stand(created, 71_000)).toBe("quote");
    expect(stand(created, 69_000)).toBe("late");
    const alone = [...created, fact("quoted", one)];
    expect(stand(alone, 71_000)).toBe("quote");
    // The app itself takes no quote with less than a minute left
    expect(stand(alone, 69_000)).toBe("wait");
    expect(stand(created, -1)).toBe("late");
    expect(stand([...created, fact("opened")], -40_000)).toBe("late");
  });

  it("goes on with one quote, and asks back only its deposit", () => {
    const alone = [...created, fact("quoted", one)];
    expect(stand(alone, 20_000)).toBe("wait");
    expect(stand([...alone, fact("opened")], -40_000)).toBe("award");
    const audited = [...alone, fact("opened"), fact("awarded"), fact("paid"), fact("signed")];
    expect(stand(audited, -40_000)).toBe("deposits");
    expect(stand([...audited, fact("refunded", one)], -40_000)).toBe("done");
  });

  it("follows what the person did with the page's own buttons", () => {
    expect(stand([...paid, fact("refunded", one), fact("refunded", two)], -40_000)).toBe("audit");
    expect(stand([...created, fact("cancelled")])).toBe("ended");
    expect(stand([...opened, fact("void")], -40_000)).toBe("ended");
  });
});
