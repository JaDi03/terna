import { Address, scValToNative, xdr } from "@stellar/stellar-sdk";
import { publishedAt, type Phase } from "@terna/client";
import { beforeEach, expect, it, vi } from "vitest";
import { Closer } from "../src/closer.ts";
import type { Call } from "../src/relay.ts";

const CONTRACT = "CAHJCILDR2NEJI7VSNCF7EPVTHAIEPQQMGGVL3JTYZZPREBGAYFACWIU";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** drand publishes a round every 3 s: RFQ n opens at minute n. */
const roundOf = (id: number) => BigInt(1 + (id * MINUTE) / 3000);
const START = publishedAt(1n).getTime();

let now: number;
let phases: Phase[];
let sent: number[];
let expired: number[];
let fails: number[];
let unreadable: number[];
let closer: Closer;

beforeEach(() => {
  now = START;
  phases = ["open", "open"];
  sent = [];
  expired = [];
  fails = [];
  unreadable = [];
  vi.spyOn(console, "log").mockReturnValue();
  vi.spyOn(console, "error").mockReturnValue();
  // Stand-ins: no network in these tests. RFQ n closes a minute before its round, which is out at minute n
  closer = new Closer({
    contract: CONTRACT,
    count: () => Promise.resolve(phases.length),
    rfq: (id) => {
      if (unreadable.includes(id)) return Promise.reject(new Error("the network does not answer"));
      const phase = phases[id - 1] ?? "open";
      const closesAt = new Date(START + (id - 1) * MINUTE);
      return Promise.resolve({ phase: phase === "open" && now >= closesAt.getTime() ? "opening" : phase, closesAt, drandRound: roundOf(id) });
    },
    signature: (round) => (fails.some((id) => roundOf(id) === round) ? Promise.reject(new Error("drand is down")) : Promise.resolve(new Uint8Array(96))),
    relay: {
      submit: (call, lane) => {
        expect(lane).toBe("own");
        const { method, id } = read(call);
        (method === "close" ? sent : expired).push(id);
        return Promise.resolve({ status: "sent", hash: "00" });
      },
    },
    now: () => now,
  });
});

function read({ func, auth }: Call): { method: string; id: number } {
  const call = xdr.HostFunction.fromXdr(func, "base64");
  if (call.type !== "hostFunctionTypeInvokeContract" || auth.length > 0) throw new Error("not a call anyone may make");
  expect(Address.fromScAddress(call.invokeContract.contractAddress).toString()).toBe(CONTRACT);
  const method = new TextDecoder().decode(call.invokeContract.functionName.bytes);
  expect(["close", "expire"]).toContain(method);
  expect(call.invokeContract.args).toHaveLength(method === "close" ? 2 : 1);
  return { method, id: Number(scValToNative(call.invokeContract.args[0] ?? xdr.ScVal.scvVoid())) };
}

const at = async (time: number) => {
  now = START + time;
  await closer.tick();
};

it("closes each RFQ after its deadline, once", async () => {
  await at(0);
  await at(MINUTE);
  expect(sent).toEqual([]);
  await at(MINUTE + 10_000);
  expect(sent).toEqual([1]);
  phases[0] = "closed";
  await at(2 * MINUTE + 10_000);
  await at(10 * MINUTE);
  expect(sent.filter((id) => id === 1)).toEqual([1]);
  expect(sent).toContain(2);
});

it("finds what was left to close after a restart, and leaves the rest alone", async () => {
  phases = ["paid", "open", "cancelled"];
  await at(30 * MINUTE);
  expect(sent).toEqual([2]);
});

it("keeps closing the others when one fails, and waits longer each time", async () => {
  fails = [1];
  await at(5 * MINUTE);
  expect(sent).toEqual([2]);
  phases[1] = "closed";
  const signature = vi.mocked(console.error);
  for (let tick = 1; tick <= 60; tick++) await at(5 * MINUTE + tick * 10_000);
  expect(signature.mock.calls.length).toBeLessThan(8);
  fails = [];
  await at(60 * MINUTE);
  expect(sent.at(-1)).toBe(1);
});

it("closes the others when one cannot be read, and that one as soon as it can", async () => {
  unreadable = [1];
  await at(5 * MINUTE);
  expect(sent).toEqual([2]);
  phases[1] = "closed";
  unreadable = [];
  await at(6 * MINUTE);
  expect(sent).toEqual([2, 1]);
});

it("expires an RFQ that nobody decided 7 days after its deadline, once", async () => {
  await at(5 * MINUTE);
  phases = ["closed", "closed"];
  await at(6 * MINUTE);
  await at(7 * DAY - MINUTE);
  expect(expired).toEqual([]);
  // RFQ 1 closed at the start and RFQ 2 a minute later
  await at(7 * DAY + 30_000);
  expect(expired).toEqual([1]);
  phases[0] = "void";
  await at(7 * DAY + 2 * MINUTE);
  phases[1] = "void";
  await at(8 * DAY);
  await at(9 * DAY);
  expect(expired).toEqual([1, 2]);
  expect(sent).toEqual([1, 2]);
});

it("never expires what was decided in time", async () => {
  await at(5 * MINUTE);
  phases = ["awarded", "cancelled"];
  await at(8 * DAY);
  await at(30 * DAY);
  expect(expired).toEqual([]);
});

it("expires what a restart finds undecided, even if drand never gave its signature", async () => {
  phases = ["closed", "open", "paid", "void"];
  fails = [2];
  await at(8 * DAY);
  expect(expired).toEqual([1, 2]);
  expect(sent).toEqual([]);
});
