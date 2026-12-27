import { DailyLimits } from "@terna/server/limits";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDemo } from "../src/app.ts";
import type { DemoSet } from "../src/companies.ts";
import { Lending } from "../src/lending.ts";
import type { TopUp } from "../src/treasury.ts";
import { decode } from "../src/wire.ts";
import { idsOf, newSet } from "./set.ts";

const HASH = "ab".repeat(32);

let set: DemoSet;
let app: ReturnType<typeof createDemo>;
let client: string;
let now: number;
const send = vi.fn<(account: string, amount: bigint) => Promise<TopUp>>();
// Stand-ins: no network in these tests
const desk = { latest: vi.fn(), audit: vi.fn(), request: vi.fn(), prices: vi.fn(), rule: vi.fn(), anchor: vi.fn(), confirmStray: vi.fn() };

beforeAll(async () => {
  set = await newSet();
});
beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockReturnValue();
  client = "192.0.2.1";
  now = Date.now();
  send.mockResolvedValue({ status: "sent", hash: "00" });
  app = createDemo({
    set,
    lending: new Lending(":memory:", () => now),
    limits: new DailyLimits(),
    desk,
    treasury: { send },
    clientAddress: () => client,
  });
});

const post = (path: string, body: unknown = {}, token = "") =>
  app.request(path, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });

async function borrow(): Promise<string> {
  const response = await post("/demo/runs");
  expect(response.status).toBe(200);
  return ((await response.json()) as { token: string }).token;
}

describe("runs", () => {
  it("lends the companies with their keys, and nothing else", async () => {
    const response = await post("/demo/runs");
    const run = (await response.json()) as { companies: object[] };
    expect(Object.keys(run)).toEqual(["token", "until", "companies"]);
    expect(run.companies).toHaveLength(3);
    for (const company of run.companies) expect(Object.keys(company)).toEqual(["role", "name", "id", "recoveryKey"]);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("gives them to only one of two that ask at once, and says when to try again", async () => {
    const answers = await Promise.all([post("/demo/runs"), post("/demo/runs")]);
    expect(answers.map(({ status }) => status)).toEqual([200, 409]);
    const busy = (await answers[1].json()) as { error: string; freeAt: string };
    expect(busy.error).toBe("busy");
    expect(Date.parse(busy.freeAt)).toBeGreaterThan(now);
  });

  it("renews and ends only with its token", async () => {
    const token = await borrow();
    for (const wrong of ["", "0".repeat(64), `${token}0`]) {
      expect((await post("/demo/runs/renew", {}, wrong)).status).toBe(401);
      expect((await post("/demo/runs/end", {}, wrong)).status).toBe(401);
    }
    expect((await post("/demo/runs/renew", {}, token)).status).toBe(200);
    expect((await post("/demo/runs/end", {}, token)).status).toBe(200);
    expect((await post("/demo/runs/renew", {}, token)).status).toBe(401);
  });

  it("stops one client that takes them again and again, and not the next one", async () => {
    for (let i = 0; i < 12; i++) await post("/demo/runs/end", {}, await borrow());
    expect((await post("/demo/runs")).status).toBe(429);
    client = "192.0.2.2";
    await borrow();
  });
});

describe("funds", () => {
  it("sends USDC once to a company of the set, at the address this server knows", async () => {
    const token = await borrow();
    const [buyer, supplier] = idsOf(set);
    expect(await (await post("/demo/runs/funds", { company: buyer }, token)).json()).toEqual({ status: "sent", hash: "00" });
    expect(await (await post("/demo/runs/funds", { company: buyer }, token)).json()).toEqual({ status: "already" });
    await post("/demo/runs/funds", { company: supplier }, token);
    expect(send.mock.calls).toEqual([
      [set.buyer.account, 400_000_000n],
      [set.suppliers[0]?.account, 100_000_000n],
    ]);
  });

  it("sends nothing without the loan, to anyone else, or with an address in the request", async () => {
    const [buyer] = idsOf(set);
    expect((await post("/demo/runs/funds", { company: buyer })).status).toBe(401);
    const token = await borrow();
    expect((await post("/demo/runs/funds", { company: HASH }, token)).status).toBe(400);
    expect((await post("/demo/runs/funds", { company: buyer, account: "G" }, token)).status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });

  it("does not send again when the first one had no answer", async () => {
    const token = await borrow();
    const [buyer] = idsOf(set);
    send.mockResolvedValue({ status: "unknown" });
    expect(await (await post("/demo/runs/funds", { company: buyer }, token)).json()).toEqual({ status: "unknown" });
    await post("/demo/runs/funds", { company: buyer }, token);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("lets a company ask again in the same loan when nothing was sent", async () => {
    const token = await borrow();
    const [buyer] = idsOf(set);
    const ask = () => post("/demo/runs/funds", { company: buyer }, token);
    send.mockRejectedValueOnce(new Error("no network"));
    expect((await ask()).status).toBe(503);
    send.mockResolvedValueOnce({ status: "refused" });
    expect(await (await ask()).json()).toEqual({ status: "refused" });
    expect(await (await ask()).json()).toEqual({ status: "sent", hash: "00" });
    expect(await (await ask()).json()).toEqual({ status: "already" });
  });

  it("stops one client before it takes the USDC of everyone", async () => {
    const ids = idsOf(set);
    for (let i = 0; i < 2; i++) {
      const token = await borrow();
      for (const company of ids) expect((await post("/demo/runs/funds", { company }, token)).status).toBe(200);
      await post("/demo/runs/end", {}, token);
    }
    const token = await borrow();
    expect((await post("/demo/runs/funds", { company: ids[0] }, token)).status).toBe(429);
    client = "192.0.2.77";
    expect((await post("/demo/runs/funds", { company: ids[0] }, token)).status).toBe(200);
  });

  it("stops at the day's total, whoever asks", async () => {
    const [buyer, supplier] = idsOf(set);
    for (let i = 0; i < 10; i++) {
      client = `192.0.2.${String(i)}`;
      const token = await borrow();
      for (const company of [buyer, supplier]) expect((await post("/demo/runs/funds", { company }, token)).status).toBe(200);
      await post("/demo/runs/end", {}, token);
    }
    expect((await post("/demo/runs/funds", { company: buyer }, await borrow())).status).toBe(429);
    expect(send).toHaveBeenCalledTimes(20);
  });
});

describe("audits", () => {
  it("gives an audit as it is, and asks the network once for many readers", async () => {
    desk.audit.mockResolvedValue({ rfq: { id: 5, bond: 1n }, names: new Map() });
    const answers = await Promise.all([app.request("/demo/audits/5"), app.request("/demo/audits/5")]);
    for (const answer of answers) expect(decode(await answer.text())).toEqual({ rfq: { id: 5, bond: 1n }, names: new Map() });
    expect(desk.audit).toHaveBeenCalledTimes(1);
  });

  it("answers the same for an RFQ of someone else and for one that is not there", async () => {
    desk.audit.mockResolvedValue(null);
    desk.request.mockResolvedValue(null);
    for (const id of ["8", "999999999", "0", "x", "1e3"]) {
      const response = await app.request(`/demo/audits/${id}`);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "not found" });
    }
    expect((await app.request("/demo/audits/8/request", { method: "POST", body: "x" })).status).toBe(404);
  });

  it("signs only during a loan, and passes on only what it checked", async () => {
    const anchor = { reportHash: HASH, recordHash: HASH };
    const rule = { supplier: HASH, upheld: true };
    const stray = { supplier: HASH, changeNote: "5", amount: "10" };
    const calls = [["anchor", anchor], ["rule", rule], ["stray", stray]] as const;
    for (const [path, body] of calls) expect((await post(`/demo/audits/5/${path}`, body)).status).toBe(401);
    const token = await borrow();
    for (const [path, body] of calls) {
      expect((await post(`/demo/audits/5/${path}`, { ...body, extra: 1 }, token)).status).toBe(400);
      expect((await post(`/demo/audits/5/${path}`, { ...body, ...("supplier" in body ? { supplier: "x" } : { reportHash: "x" }) }, token)).status).toBe(400);
    }
    for (const call of [desk.anchor, desk.rule, desk.confirmStray]) expect(call).not.toHaveBeenCalled();
    desk.anchor.mockResolvedValue({ status: "sent", hash: "00" });
    desk.rule.mockResolvedValue(null);
    desk.confirmStray.mockResolvedValue(false);
    expect(await (await post("/demo/audits/5/anchor", anchor, token)).json()).toEqual({ status: "sent", hash: "00" });
    expect((await post("/demo/audits/5/rule", rule, token)).status).toBe(404);
    expect(await (await post("/demo/audits/5/stray", stray, token)).json()).toEqual({ confirmed: false });
    expect(desk.anchor).toHaveBeenCalledWith(5, anchor);
    expect(desk.confirmStray).toHaveBeenCalledWith(5, HASH, { changeNote: 5n, amount: 10n });
  });

  it("refuses a body that is too long", async () => {
    const body = "x".repeat(64 * 1024 + 1);
    expect((await app.request("/demo/audits/5/request", { method: "POST", body })).status).toBe(413);
    expect((await post("/demo/runs", { a: "x".repeat(2048) })).status).toBe(413);
    expect(desk.request).not.toHaveBeenCalled();
  });

  it("says nothing of what failed", async () => {
    desk.audit.mockRejectedValue(new Error("the view key 0x12 failed"));
    const response = await app.request("/demo/audits/5");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "unavailable" });
  });
});
