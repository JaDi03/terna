import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { IDLE_MS, Lending, MOST_MS } from "../src/lending.ts";

let folder: string;
let path: string;
let now: number;
let lending: Lending;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "terna-demo-"));
  path = join(folder, "demo.db");
  now = 1_000_000;
  lending = new Lending(path, () => now);
});
afterEach(() => {
  lending.close();
  rmSync(folder, { recursive: true });
});

const lend = () => {
  const loan = lending.lend();
  if (!loan) throw new Error("not lent");
  return loan.token;
};

it("lends to one tour at a time, also after a restart", () => {
  const token = lend();
  expect(lending.lend()).toBeNull();
  lending.close();
  lending = new Lending(path, () => now);
  expect(lending.lend()).toBeNull();
  expect(lending.holds(token)).toBe(true);
  expect(lending.holds("0".repeat(64))).toBe(false);
});

it("is free again when the tour ends or goes silent", () => {
  expect(lending.end(lend())).toBe(true);
  const token = lend();
  now += IDLE_MS;
  expect(lending.renew(token)).toBeNull();
  expect(lending.holds(lend())).toBe(true);
  expect(lending.holds(token)).toBe(false);
  expect(lending.end(token)).toBe(false);
});

it("lasts while the tour goes on, and never past the longest time", () => {
  const start = now;
  const token = lend();
  while (now + IDLE_MS - 1000 < start + MOST_MS) {
    now += IDLE_MS - 1000;
    expect(lending.renew(token)).not.toBeNull();
  }
  expect(lending.freeAt()?.getTime()).toBe(start + MOST_MS);
  now = start + MOST_MS;
  expect(lending.renew(token)).toBeNull();
});

it("tops each company up once in a loan", () => {
  const token = lend();
  expect(lending.topUp(token, "a")).toBe(true);
  expect(lending.topUp(token, "a")).toBe(false);
  expect(lending.topUp(token, "b")).toBe(true);
  expect(lending.topUp("0".repeat(64), "c")).toBe(false);
  lending.end(token);
  expect(lending.topUp(lend(), "a")).toBe(true);
});

it("keeps no token as it is", () => {
  const token = lend();
  lending.close();
  expect(readFileSync(path).includes(token)).toBe(false);
  lending = new Lending(path, () => now);
});
