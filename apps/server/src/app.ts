import { createHash } from "node:crypto";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { strayMessage } from "@terna/client";
import { accountMessage, auditMessage, isCompanyName, MAX_DOCUMENT_BYTES, supplierMessage } from "@terna/client/messages";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import type { History } from "./history.ts";
import type { DailyLimits } from "./limits.ts";
import { isAuditorCall, signedCall, type Lane, type Relay, type SignedCall } from "./relay.ts";
import type { Sponsor } from "./sponsor.ts";
import type { Store } from "./store.ts";

export interface Services {
  contract: string;
  pool: string;
  /** The contract that moves USDC between accounts. */
  usdc: string;
  passphrase: string;
  store: Store;
  limits: DailyLimits;
  sponsor: Sponsor;
  relay: Relay;
  /** The auditor's public key. Its private one never reaches this server. */
  auditorIdentity: string;
  /** Companies the contract accepts bids from. */
  approvedSuppliers: () => Promise<string[]>;
  latestLedger: () => Promise<number>;
  hasBids: (rfq: number) => Promise<boolean>;
  clientAddress: (c: Context) => string;
  /** The pool's history, if this server has a bootnode. */
  history: History | null;
}

const PER_DAY = {
  accounts: { client: 40, company: 40, total: 500 },
  relay: { client: 200, account: 20, poolMoves: 30, total: 2000 },
  documents: { client: 40, total: 1000 },
  suppliers: { client: 10, total: 200 },
  audits: { client: 100, total: 300 },
  // Opening a balance takes a few
  history: { client: 2000 },
};
const SUPPLIER_LIST = 500;
const STRAY_LIST = 50;
const EVENT_PAGE = 500;
const EVENT_ID = /^[0-9]{19}-[0-9]{10}$/;
const HEX_32 = /^[0-9a-f]{64}$/;
const HEX_64 = /^[0-9a-f]{128}$/;
const UNITS = /^(0|[1-9][0-9]{0,77})$/;

/** The body as an object holding exactly these keys, or null. */
async function fields<K extends string>(c: Context, keys: readonly K[]): Promise<Record<K, unknown> | null> {
  const body: unknown = await c.req.json().catch(() => null);
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const given = Object.keys(body);
  return given.length === keys.length && keys.every((key) => given.includes(key)) ? (body as Record<K, unknown>) : null;
}

const matches = (value: unknown, pattern: RegExp): value is string => typeof value === "string" && pattern.test(value);
const isAccount = (value: unknown): value is string =>
  typeof value === "string" && StrKey.isValidEd25519PublicKey(value);

function signedBy(identity: string, message: Uint8Array, signature: string): boolean {
  try {
    const key = Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(Buffer.from(identity, "hex")));
    return key.verify(message, Buffer.from(signature, "hex"));
  } catch {
    return false;
  }
}

function isEventRequest(request: string): boolean {
  try {
    const call: unknown = JSON.parse(request);
    return typeof call === "object" && call !== null && "method" in call && call.method === "getEvents";
  } catch {
    return false;
  }
}

export function createApp(services: Services): Hono {
  const { contract, pool, usdc, passphrase, store, limits, sponsor, relay, auditorIdentity, approvedSuppliers, latestLedger, hasBids, clientAddress, history } = services;
  const app = new Hono();
  const small = bodyLimit({ maxSize: 2 * 1024 });
  const invalid = (c: Context) => c.json({ error: "invalid" }, 400);
  const forbidden = (c: Context) => c.json({ error: "forbidden" }, 403);
  const spent = (c: Context) => c.json({ error: "limit" }, 429);

  /** Accounts of approved suppliers, and of buyers with bids. Not whose they are, and only until a restart. */
  const parties = new Set<string>();
  /** Bids need an approved supplier. What works without one, anybody can do as often as they like. */
  const laneOf = async ({ account, method, isPoolMove, isSend, rfq }: SignedCall): Promise<Lane> => {
    if (method === "create_rfq") return "start";
    if (isPoolMove || isSend) return parties.has(account) ? "follow" : "start";
    if (method === "declare_void" || method === "cancel") return rfq !== null && (await hasBids(rfq).catch(() => false)) ? "follow" : "start";
    return "follow";
  };

  app.use(secureHeaders());
  app.use("/api/*", async (c, next) => {
    await next();
    if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
  });
  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ error: "invalid" }, error.status);
    console.error(`${c.req.method} ${c.req.path}:`, error.message);
    return c.json({ error: "unavailable" }, 503);
  });
  app.notFound((c) => c.json({ error: "not found" }, 404));

  app.post("/api/accounts", small, async (c) => {
    const body = await fields(c, ["account", "identity", "signature", "usdc"]);
    if (!body || typeof body.usdc !== "boolean" || !isAccount(body.account) || !matches(body.identity, HEX_32) || !matches(body.signature, HEX_64)) {
      return invalid(c);
    }
    const { account, identity, signature } = body as Record<"account" | "identity" | "signature", string>;
    if (!signedBy(identity, accountMessage(contract, account), signature)) return forbidden(c);
    const caps = PER_DAY.accounts;
    // Strangers can use up the total of the day; an approved supplier must still be able to bid
    const known = (await approvedSuppliers().catch((): string[] => [])).includes(identity);
    const allowed = limits.take({
      [`accounts/client/${clientAddress(c)}`]: caps.client,
      [`accounts/company/${identity}`]: caps.company,
      ...(!known && { accounts: caps.total }),
    });
    if (!allowed) return spent(c);
    if (known) parties.add(account);
    return c.json(await sponsor.prepare(account, body.usdc));
  });

  app.post("/api/accounts/confirm", small, async (c) => {
    const body = await fields(c, ["account", "signature"]);
    if (!body || !isAccount(body.account) || !matches(body.signature, HEX_64)) return invalid(c);
    const result = await sponsor.confirm(body.account, Buffer.from(body.signature, "hex"));
    return c.json({ status: result });
  });

  app.post("/api/relay", bodyLimit({ maxSize: 48 * 1024 }), async (c) => {
    const body = await fields(c, ["func", "auth"]);
    if (!body || typeof body.func !== "string" || !Array.isArray(body.auth)) return invalid(c);
    if (!body.auth.every((entry) => typeof entry === "string")) return invalid(c);
    const call = { func: body.func, auth: body.auth };
    // A signature that ran out is refused by the contract anyway: without the ledger, only the limits see it
    const ledger = await latestLedger().catch(() => 0);
    const signed = signedCall(call, { rfq: contract, pool, usdc, passphrase }, ledger);
    if (!signed) return forbidden(c);
    const caps = PER_DAY.relay;
    const client = clientAddress(c);
    if (!limits.take({ [`relay/client/${client}`]: caps.client })) return spent(c);
    // A copy of a call already sent: how the first one ended is on the ledger
    if (!limits.take({ [`relay/call/${signed.id}`]: 1 })) return c.json({ status: "unknown" });
    const lane = await laneOf(signed);
    const total = `relay/${lane}`;
    const allowed = limits.take({
      [`relay/account/${signed.account}`]: caps.account,
      ...(signed.isPoolMove && { [`relay/pool/${client}`]: caps.poolMoves }),
      [total]: caps.total,
    });
    if (!allowed) return spent(c);
    const result = await relay.submit(call, lane);
    // What never got into the ledger cost nothing: it must not use up everyone's total
    if (result.status === "refused") limits.giveBack(total);
    else if (lane === "follow") parties.add(signed.account);
    return c.json(result);
  });

  app.put("/api/requests/:hash", bodyLimit({ maxSize: MAX_DOCUMENT_BYTES }), async (c) => {
    const hash = c.req.param("hash");
    const body = new Uint8Array(await c.req.arrayBuffer());
    if (!HEX_32.test(hash) || createHash("sha256").update(body).digest("hex") !== hash) return invalid(c);
    const caps = PER_DAY.documents;
    if (!limits.take({ [`documents/client/${clientAddress(c)}`]: caps.client, documents: caps.total })) return spent(c);
    store.putDocument(hash, body);
    return c.json({ status: "saved" });
  });

  app.get("/api/requests/:hash", (c) => {
    const document = store.document(c.req.param("hash"));
    if (!document) return c.json({ error: "not found" }, 404);
    return c.body(document, 200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": "attachment",
      "Cache-Control": "public, max-age=31536000, immutable",
    });
  });

  app.post("/api/suppliers", small, async (c) => {
    const body = await fields(c, ["identity", "name", "encryptionKey", "signature"]);
    if (!body || typeof body.name !== "string" || !isCompanyName(body.name)) return invalid(c);
    if (!matches(body.identity, HEX_32) || !matches(body.encryptionKey, HEX_32) || !matches(body.signature, HEX_64)) {
      return invalid(c);
    }
    const { identity, name, encryptionKey, signature } = body as Record<keyof typeof body, string>;
    if (!signedBy(identity, supplierMessage(contract, name, encryptionKey), signature)) return forbidden(c);
    const caps = PER_DAY.suppliers;
    if (!limits.take({ [`suppliers/client/${clientAddress(c)}`]: caps.client, suppliers: caps.total })) return spent(c);
    if (!store.addSupplier({ identity, name, encryptionKey, signature })) return c.json({ error: "conflict" }, 409);
    return c.json({ status: "received" });
  });

  app.post("/api/audit", small, async (c) => {
    const body = await fields(c, ["func", "signature"]);
    if (!body || typeof body.func !== "string" || !matches(body.signature, HEX_64)) return invalid(c);
    const { func, signature } = body as Record<keyof typeof body, string>;
    if (!isAuditorCall(func, contract) || !signedBy(auditorIdentity, auditMessage(contract, func), signature)) return forbidden(c);
    const caps = PER_DAY.audits;
    if (!limits.take({ [`audits/client/${clientAddress(c)}`]: caps.client, audits: caps.total })) return spent(c);
    // What the auditor signed is inside the call, so anyone may send it
    return c.json(await relay.submit({ func, auth: [] }, "follow"));
  });

  app.post("/api/strays", small, async (c) => {
    const body = await fields(c, ["supplier", "changeNote", "amount", "signature"]);
    if (!body || !matches(body.supplier, HEX_32) || !matches(body.signature, HEX_64)) return invalid(c);
    if (!matches(body.changeNote, UNITS) || !matches(body.amount, UNITS)) return invalid(c);
    const stray = body as Record<keyof typeof body, string>;
    const [changeNote, amount] = [BigInt(stray.changeNote), BigInt(stray.amount)];
    if (changeNote >= 2n ** 256n || amount >= 2n ** 127n) return invalid(c);
    const message = strayMessage(contract, stray.supplier, { changeNote, amount });
    if (!signedBy(auditorIdentity, message, stray.signature)) return forbidden(c);
    store.putStray(stray);
    return c.json({ status: "saved" });
  });

  app.get("/api/strays/:supplier", (c) => {
    const supplier = c.req.param("supplier");
    return HEX_32.test(supplier) ? c.json({ strays: store.strays(supplier, STRAY_LIST) }) : invalid(c);
  });

  // Anyone can ask to be a supplier: the list always has room for the approved ones
  app.get("/api/suppliers", async (c) => c.json({ suppliers: store.suppliers(SUPPLIER_LIST, await approvedSuppliers()) }));

  // What the contract said, for when the public RPC has forgotten it. `after` is the id of the last event read
  app.get("/api/events", (c) => {
    const after = c.req.query("after") ?? "";
    if (after && !EVENT_ID.test(after)) return invalid(c);
    const { since = null, until = null } = store.archive(contract) ?? {};
    return c.json({ since, until, events: store.events(contract, after, EVENT_PAGE) });
  });

  // The bootnode's own limit would see everyone behind the proxy as one client. Its other method asks the public RPC
  app.post("/bootnode/", bodyLimit({ maxSize: 8 * 1024 }), async (c) => {
    if (!history) return c.json({ error: "not found" }, 404);
    const request = await c.req.text();
    if (!isEventRequest(request)) return invalid(c);
    if (!limits.take({ [`history/client/${clientAddress(c)}`]: PER_DAY.history.client })) return spent(c);
    const { status, body } = await history(request);
    return new Response(body, { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  });

  return app;
}
