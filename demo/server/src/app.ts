import { MAX_DOCUMENT_BYTES } from "@terna/client/messages";
import { fields, matches } from "@terna/server/body";
import { cached } from "@terna/server/cached";
import type { DailyLimits } from "@terna/server/limits";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { everyone, type DemoRole, type DemoSet } from "./companies.ts";
import type { DemoDesk } from "./desk.ts";
import type { Lending } from "./lending.ts";
import type { Treasury } from "./treasury.ts";
import { encode } from "./wire.ts";

export interface DemoServices {
  set: DemoSet;
  lending: Lending;
  limits: DailyLimits;
  desk: Pick<DemoDesk, "latest" | "audit" | "request" | "prices" | "rule" | "anchor" | "confirmStray">;
  treasury: Treasury;
  clientAddress: (c: Context) => string;
}

const PER_DAY = {
  runs: { client: 12, total: 400 },
  // A tour asks for three at most
  topUps: { client: 6, total: 20 },
  reads: { client: 1000 },
  signatures: { client: 40, total: 200 },
};
/** The buyer pays; a supplier only leaves its deposit and gets it back. */
const TOP_UP: Record<DemoRole, bigint> = { buyer: 400_000_000n, supplier: 100_000_000n };
/** Each audit asks the network about ten things: the same one is not made again for this long. */
const AUDIT_MS = 5_000;

const HEX_32 = /^[0-9a-f]{64}$/;
const UNITS = /^(0|[1-9][0-9]{0,77})$/;
const RFQ_ID = /^[1-9][0-9]{0,8}$/;

export function createDemo({ set, lending, limits, desk, treasury, clientAddress }: DemoServices): Hono {
  const app = new Hono();
  const small = bodyLimit({ maxSize: 2 * 1024 });
  const invalid = (c: Context) => c.json({ error: "invalid" }, 400);
  const expired = (c: Context) => c.json({ error: "expired" }, 401);
  const missing = (c: Context) => c.json({ error: "not found" }, 404);
  const spent = (c: Context) => c.json({ error: "limit" }, 429);
  const send = (c: Context, value: unknown) => c.body(encode(value), 200, { "Content-Type": "application/json" });

  const tokenOf = (c: Context) => /^Bearer ([0-9a-f]{64})$/.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
  const idOf = (c: Context) => {
    const id = c.req.param("id") ?? "";
    return RFQ_ID.test(id) ? Number(id) : 0;
  };
  const mayRead = (c: Context) => limits.take({ [`reads/client/${clientAddress(c)}`]: PER_DAY.reads.client });
  const maySign = (c: Context) =>
    limits.take({ [`signatures/client/${clientAddress(c)}`]: PER_DAY.signatures.client, signatures: PER_DAY.signatures.total });

  const latest = cached(() => desk.latest(), AUDIT_MS);
  const prices = cached(() => desk.prices(), AUDIT_MS);
  /** By RFQ. Only those of the demo stay here. */
  const audits = new Map<number, () => ReturnType<DemoDesk["audit"]>>();
  const auditOf = async (id: number) => {
    const ask = audits.get(id) ?? cached(() => desk.audit(id), AUDIT_MS);
    audits.set(id, ask);
    const audit = await ask().catch((error: unknown) => {
      audits.delete(id);
      throw error;
    });
    if (!audit) audits.delete(id);
    return audit;
  };

  app.use(secureHeaders());
  app.use(async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });
  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ error: "invalid" }, error.status);
    console.error(`${c.req.method} ${c.req.path}:`, error.message);
    return c.json({ error: "unavailable" }, 503);
  });
  app.notFound(missing);

  app.post("/demo/runs", small, (c) => {
    const freeAt = lending.freeAt();
    if (freeAt) return c.json({ error: "busy", freeAt: freeAt.toISOString() }, 409);
    const caps = PER_DAY.runs;
    if (!limits.take({ [`runs/client/${clientAddress(c)}`]: caps.client, runs: caps.total })) return spent(c);
    const loan = lending.lend();
    if (!loan) return c.json({ error: "busy" }, 409);
    const companies = everyone(set).map(({ role, name, id, recoveryKey }) => ({ role, name, id, recoveryKey }));
    return c.json({ token: loan.token, until: loan.until.toISOString(), companies });
  });

  app.post("/demo/runs/renew", small, (c) => {
    const until = lending.renew(tokenOf(c));
    return until ? c.json({ until: until.toISOString() }) : expired(c);
  });

  app.post("/demo/runs/end", small, (c) => (lending.end(tokenOf(c)) ? c.json({ status: "ended" }) : expired(c)));

  app.post("/demo/runs/funds", small, async (c) => {
    const body = await fields(c, ["company"]);
    const company = everyone(set).find(({ id }) => id === body?.company);
    if (!company) return invalid(c);
    const token = tokenOf(c);
    if (!lending.holds(token)) return expired(c);
    if (!mayRead(c)) return spent(c);
    const mine = `topUps/client/${clientAddress(c)}`;
    if (!limits.take({ [mine]: PER_DAY.topUps.client, topUps: PER_DAY.topUps.total })) return spent(c);
    const uncount = () => {
      limits.giveBack(mine);
      limits.giveBack("topUps");
    };
    if (!lending.topUp(token, company.id)) {
      uncount();
      return c.json({ status: "already" });
    }
    const nothingSent = () => {
      uncount();
      lending.forgetTopUp(token, company.id);
    };
    try {
      const result = await treasury.send(company.account, TOP_UP[company.role]);
      // Without an answer it may still arrive: only what surely was not sent can be asked for again
      if (result.status === "ready" || result.status === "refused") nothingSent();
      return c.json(result);
    } catch (error) {
      nothingSent();
      throw error;
    }
  });

  app.get("/demo/audits", async (c) => (mayRead(c) ? send(c, await latest()) : spent(c)));
  app.get("/demo/prices", async (c) => (mayRead(c) ? send(c, await prices()) : spent(c)));

  app.get("/demo/audits/:id", async (c) => {
    if (!mayRead(c)) return spent(c);
    const audit = await auditOf(idOf(c));
    return audit ? send(c, audit) : missing(c);
  });

  app.post("/demo/audits/:id/request", bodyLimit({ maxSize: MAX_DOCUMENT_BYTES }), async (c) => {
    if (!mayRead(c)) return spent(c);
    const document = await desk.request(idOf(c), new Uint8Array(await c.req.arrayBuffer()));
    return document ? c.json(document) : missing(c);
  });

  app.post("/demo/audits/:id/rule", small, async (c) => {
    const body = await fields(c, ["supplier", "upheld"]);
    if (!body || !matches(body.supplier, HEX_32) || typeof body.upheld !== "boolean") return invalid(c);
    if (!lending.holds(tokenOf(c))) return expired(c);
    if (!maySign(c)) return spent(c);
    const answer = await desk.rule(idOf(c), body.supplier, body.upheld);
    return answer ? c.json(answer) : missing(c);
  });

  app.post("/demo/audits/:id/anchor", small, async (c) => {
    const body = await fields(c, ["reportHash", "recordHash"]);
    if (!body || !matches(body.reportHash, HEX_32) || !matches(body.recordHash, HEX_32)) return invalid(c);
    if (!lending.holds(tokenOf(c))) return expired(c);
    if (!maySign(c)) return spent(c);
    const answer = await desk.anchor(idOf(c), { reportHash: body.reportHash, recordHash: body.recordHash });
    return answer ? c.json(answer) : missing(c);
  });

  app.post("/demo/audits/:id/stray", small, async (c) => {
    const body = await fields(c, ["supplier", "changeNote", "amount"]);
    if (!body || !matches(body.supplier, HEX_32) || !matches(body.changeNote, UNITS) || !matches(body.amount, UNITS)) return invalid(c);
    if (!lending.holds(tokenOf(c))) return expired(c);
    if (!maySign(c)) return spent(c);
    const confirmed = await desk.confirmStray(idOf(c), body.supplier, { changeNote: BigInt(body.changeNote), amount: BigInt(body.amount) });
    return confirmed === null ? missing(c) : c.json({ confirmed });
  });

  return app;
}
