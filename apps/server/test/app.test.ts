import { createHash } from "node:crypto";
import { Address, authorizeEntry, Contract, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { rulingMessage, strayMessage } from "@terna/client";
import { accountMessage, auditMessage, supplierMessage } from "@terna/client/messages";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { DailyLimits } from "../src/limits.ts";
import type { Call, Lane, RelayResult } from "../src/relay.ts";
import { Store } from "../src/store.ts";

const CONTRACT = "CAHJCILDR2NEJI7VSNCF7EPVTHAIEPQQMGGVL3JTYZZPREBGAYFACWIU";
const POOL = "CCAB677NHZ74IVNN4TOQPQDSAO4QEA5G35XEHRNNZA2EXR7AGXNBP5TM";
const USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const OTHER_CONTRACT = "CBUL2JGJDHWJU4LDZWM5TVR65QC75TYIKFF47UXZ2V5CDEBEIKTEMLZT";
const PASSPHRASE = "Test SDF Network ; September 2015";
const LEDGER = 1000;
const RFQ_WITH_BIDS = 7;
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

const auditor = Keypair.random();

let app: ReturnType<typeof createApp>;
let store: Store;
let sent: Call[];
let client: string;
let approved: string[];
let lanes: Lane[];
let answer: RelayResult;
let asked: string[];
let nonce = 0n;

beforeEach(() => {
  sent = [];
  asked = [];
  client = "192.0.2.1";
  approved = [];
  lanes = [];
  answer = { status: "sent", hash: "00" };
  store = new Store(":memory:");
  app = createApp({
    contract: CONTRACT,
    pool: POOL,
    usdc: USDC,
    passphrase: PASSPHRASE,
    latestLedger: () => Promise.resolve(LEDGER),
    hasBids: (rfq) => Promise.resolve(rfq === RFQ_WITH_BIDS),
    store,
    limits: new DailyLimits(),
    // Stand-ins: no network in these tests
    sponsor: {
      prepare: () => Promise.resolve({ status: "sign", transaction: "unsigned" }),
      confirm: () => Promise.resolve("opened"),
    },
    relay: {
      submit: (call, lane) => {
        sent.push(call);
        lanes.push(lane);
        return Promise.resolve(answer);
      },
    },
    auditorIdentity: hex(auditor.rawPublicKey()),
    approvedSuppliers: () => Promise.resolve(approved),
    clientAddress: () => client,
    history: (request) => {
      asked.push(request);
      return Promise.resolve({ status: 200, body: '{"result":{"events":[]}}' });
    },
  });
});

const post = (path: string, body: unknown) =>
  app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const identity = Keypair.random();
const accountRequest = (account = Keypair.random().publicKey(), signer = identity) => ({
  account,
  identity: hex(identity.rawPublicKey()),
  signature: hex(signer.sign(accountMessage(CONTRACT, account))),
  usdc: false,
});
const supplierRequest = (name: string, company = identity) => ({
  identity: hex(company.rawPublicKey()),
  name,
  encryptionKey: "ab".repeat(32),
  signature: hex(company.sign(supplierMessage(CONTRACT, name, "ab".repeat(32)))),
});

async function call(
  signer: Keypair,
  contract = CONTRACT,
  method = "create_rfq",
  args?: xdr.ScVal[],
  address = signer.publicKey(),
  { validUntil = LEDGER + 24, passphrase = PASSPHRASE, old = false } = {},
): Promise<Call> {
  const target = new Contract(contract);
  const invocation = target.call(method, ...(args ?? [nativeToScVal(1n, { type: "u64" })]));
  if (invocation.body.type !== "invokeHostFunction") throw new Error("not a call");
  const func = invocation.body.invokeHostFunctionOp.hostFunction;
  if (func.type !== "hostFunctionTypeInvokeContract") throw new Error("not a call");
  const credentials = new xdr.SorobanAddressCredentials({
    address: new Address(address).toScAddress(),
    nonce: ++nonce,
    signatureExpirationLedger: 0,
    signature: xdr.ScVal.scvVoid(),
  });
  const entry = new xdr.SorobanAuthorizationEntry({
    // Testnet asks for the second kind
    credentials: old
      ? xdr.SorobanCredentials.sorobanCredentialsAddress(credentials)
      : xdr.SorobanCredentials.sorobanCredentialsAddressV2(credentials),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(func.invokeContract),
      subInvocations: [],
    }),
  });
  const signed = await authorizeEntry(entry, signer, validUntil, passphrase);
  return { func: func.toXdr("base64"), auth: [signed.toXdr("base64")] };
}

describe("accounts", () => {
  it("opens one for a company that signed for it", async () => {
    expect((await post("/api/accounts", accountRequest())).status).toBe(200);
  });

  it("refuses a signature of someone else, and unknown fields", async () => {
    expect((await post("/api/accounts", accountRequest(undefined, Keypair.random()))).status).toBe(403);
    expect((await post("/api/accounts", { ...accountRequest(), startingBalance: "100" })).status).toBe(400);
    expect((await post("/api/accounts", { ...accountRequest(), account: "GABC" })).status).toBe(400);
  });

  it("stops one client at its daily cap without closing the door to the rest", async () => {
    for (let i = 0; i < 40; i++) expect((await post("/api/accounts", accountRequest())).status).toBe(200);
    expect((await post("/api/accounts", accountRequest())).status).toBe(429);
    client = "192.0.2.2";
    const other = Keypair.random();
    const account = Keypair.random().publicKey();
    const request = {
      account,
      identity: hex(other.rawPublicKey()),
      signature: hex(other.sign(accountMessage(CONTRACT, account))),
      usdc: true,
    };
    expect((await post("/api/accounts", request)).status).toBe(200);
  });
});

it("opens accounts for approved suppliers when strangers used up those of the day", async () => {
  const request = (company: Keypair) => {
    const account = Keypair.random().publicKey();
    return { account, identity: hex(company.rawPublicKey()), signature: hex(company.sign(accountMessage(CONTRACT, account))), usdc: false };
  };
  for (let i = 0; i < 500; i++) {
    client = `198.51.100.${String(Math.floor(i / 40))}`;
    expect((await post("/api/accounts", request(Keypair.random()))).status).toBe(200);
  }
  client = "192.0.2.9";
  expect((await post("/api/accounts", request(identity))).status).toBe(429);
  approved = [hex(identity.rawPublicKey())];
  expect((await post("/api/accounts", request(identity))).status).toBe(200);
});

describe("relay", () => {
  it("pays for the call of an account it never saw, such as one opened by another copy of Terna", async () => {
    expect((await post("/api/relay", await call(Keypair.random()))).status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  it("stops an account, and a client that changes accounts, at their daily caps", async () => {
    const account = Keypair.random();
    for (let i = 0; i < 20; i++) expect((await post("/api/relay", await call(account))).status).toBe(200);
    expect((await post("/api/relay", await call(account))).status).toBe(429);
    // The refused one counts for the client too
    for (let i = 21; i < 200; i++) expect((await post("/api/relay", await call(Keypair.random()))).status).toBe(200);
    expect((await post("/api/relay", await call(Keypair.random()))).status).toBe(429);
    expect(sent).toHaveLength(199);
  });

  it("pays for bids, deposits and joined notes, never for money leaving it", async () => {
    const account = Keypair.random();
    const transact = (amount: bigint, recipient = POOL) => {
      const extData = nativeToScVal(
        { ext_amount: nativeToScVal(amount, { type: "i256" }), recipient: Address.fromString(recipient) },
        { type: { ext_amount: ["symbol"], recipient: ["symbol"] } },
      );
      return call(account, POOL, "transact", [xdr.ScVal.scvVoid(), extData]);
    };
    expect((await post("/api/relay", await call(account, CONTRACT, "submit_bid"))).status).toBe(200);
    expect((await post("/api/relay", await transact(5n))).status).toBe(200);
    expect((await post("/api/relay", await transact(0n))).status).toBe(200);
    expect((await post("/api/relay", await transact(-5n, Keypair.random().publicKey()))).status).toBe(200);
    for (const contract of [POOL, CONTRACT, OTHER_CONTRACT]) {
      expect((await post("/api/relay", await transact(-5n, contract))).status).toBe(403);
    }
    expect((await post("/api/relay", await call(account, POOL, "transact"))).status).toBe(403);
    expect((await post("/api/relay", await call(account, POOL, "update_admin"))).status).toBe(403);
    expect(sent).toHaveLength(4);
    expect(new Set(lanes)).toEqual(new Set(["follow"]));
  });

  it("stops one client's pool movements, the dearest calls, before they spend the fees of everyone", async () => {
    const extData = nativeToScVal({ ext_amount: nativeToScVal(5n, { type: "i256" }) }, { type: { ext_amount: ["symbol"] } });
    const move = () => call(Keypair.random(), POOL, "transact", [xdr.ScVal.scvVoid(), extData]);
    for (let i = 0; i < 30; i++) expect((await post("/api/relay", await move())).status).toBe(200);
    expect(new Set(lanes)).toEqual(new Set(["start"]));
    expect((await post("/api/relay", await move())).status).toBe(429);
    expect((await post("/api/relay", await call(Keypair.random()))).status).toBe(200);
  });

  const send = (signer: Keypair, to = Keypair.random().publicKey(), contract = USDC, method = "transfer") =>
    call(signer, contract, method, [
      Address.fromString(signer.publicKey()).toScVal(),
      Address.fromString(to).toScVal(),
      nativeToScVal(5n, { type: "i128" }),
    ]);

  it("pays for USDC sent to a person's account, never to a contract, where it would get stuck", async () => {
    const account = Keypair.random();
    expect((await post("/api/relay", await send(account))).status).toBe(200);
    for (const contract of [POOL, CONTRACT, USDC]) expect((await post("/api/relay", await send(account, contract))).status).toBe(403);
    expect((await post("/api/relay", await send(account, undefined, OTHER_CONTRACT))).status).toBe(403);
    for (const method of ["approve", "burn", "transfer_from"]) {
      expect((await post("/api/relay", await send(account, undefined, USDC, method))).status).toBe(403);
    }
    expect((await post("/api/relay", await call(account, USDC, "transfer", []))).status).toBe(403);
    expect(sent).toHaveLength(1);
  });

  it("never lets strangers who send USDC use up the calls of purchases under way", async () => {
    const [stranger, supplier] = [Keypair.random(), Keypair.random()];
    await post("/api/relay", await send(stranger));
    expect(lanes).toEqual(["start"]);
    for (let i = 1; i < 20; i++) expect((await post("/api/relay", await send(stranger))).status).toBe(200);
    expect((await post("/api/relay", await send(stranger))).status).toBe(429);
    approved = [hex(identity.rawPublicKey())];
    expect((await post("/api/accounts", accountRequest(supplier.publicKey()))).status).toBe(200);
    expect((await post("/api/relay", await send(supplier))).status).toBe(200);
    expect(lanes.at(-1)).toBe("follow");
  });

  it("pays for nothing else", async () => {
    const account = Keypair.random();
    const good = await call(account);
    const refused = [
      await call(account, CONTRACT, "create_rfq", undefined, OTHER_CONTRACT),
      await call(account, OTHER_CONTRACT),
      await call(account, CONTRACT, "add_supplier"),
      { ...good, auth: [] },
      { ...good, auth: [...good.auth, ...good.auth] },
      { ...good, func: "AAAA" },
    ];
    for (const body of refused) expect((await post("/api/relay", body)).status).toBe(403);
    expect(sent).toHaveLength(0);
  });

  it("lets nobody spend the calls of an account without its signature on this call, on this network, in time", async () => {
    const victim = Keypair.random();
    const stranger = Keypair.random();
    const good = await call(victim);
    const other = await call(victim, CONTRACT, "award");
    const signedWith = async (signature: xdr.ScVal) => {
      const { func, auth } = await call(victim);
      const entry = xdr.SorobanAuthorizationEntry.fromXdr(auth[0] ?? "", "base64");
      if (entry.credentials.type !== "sorobanCredentialsAddressV2") throw new Error("not a signed call");
      const { address, nonce: number, signatureExpirationLedger } = entry.credentials.addressV2;
      const credentials = new xdr.SorobanAddressCredentials({ address, nonce: number, signatureExpirationLedger, signature });
      const forged = new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(credentials),
        rootInvocation: entry.rootInvocation,
      });
      return { func, auth: [forged.toXdr("base64")] };
    };
    const strangersFor = (key: Uint8Array) =>
      nativeToScVal([{ public_key: key, signature: stranger.sign(Buffer.alloc(32)) }], {
        type: { public_key: ["symbol", "bytes"], signature: ["symbol", "bytes"] },
      });
    const refused = [
      await signedWith(xdr.ScVal.scvU32(1)),
      await signedWith(strangersFor(victim.rawPublicKey())),
      await signedWith(strangersFor(stranger.rawPublicKey())),
      { func: good.func, auth: other.auth },
      await call(victim, CONTRACT, "award", undefined, undefined, { validUntil: LEDGER - 1 }),
      await call(victim, CONTRACT, "award", undefined, undefined, { passphrase: "Public Global Stellar Network ; September 2015" }),
    ];
    for (const body of refused) for (let i = 0; i < 25; i++) expect((await post("/api/relay", body)).status).toBe(403);
    expect(sent).toHaveLength(0);
    expect(await (await post("/api/relay", good)).json()).toEqual(answer);
    // A copy of what the victim sent, now public, is not sent again and costs the victim nothing
    for (let i = 0; i < 25; i++) expect(await (await post("/api/relay", good)).json()).toEqual({ status: "unknown" });
    expect(sent).toHaveLength(1);
    expect((await post("/api/relay", other)).status).toBe(200);
    expect((await post("/api/relay", await call(victim, CONTRACT, "award", undefined, undefined, { old: true }))).status).toBe(200);
  });

  it("keeps purchases under way going when strangers used up the calls of the day", async () => {
    const flood = async (clients: number, method = "create_rfq") => {
      const statuses: number[] = [];
      for (let i = 0; i < clients; i++) {
        client = `client ${String(sent.length)} ${method}`;
        for (let n = 0; n < 200; n++) statuses.push((await post("/api/relay", await call(Keypair.random(), CONTRACT, method))).status);
      }
      return statuses.filter((status) => status === 200).length;
    };
    // Calls that never reached the network leave the total as it was
    answer = { status: "refused" };
    expect(await flood(1)).toBe(200);
    answer = { status: "sent", hash: "00" };
    expect(await flood(5)).toBe(1000);
    // An RFQ of their own without bids: they can declare it void, but that is no purchase under way
    expect(await flood(6, "declare_void")).toBe(1000);
    client = "192.0.2.9";
    expect((await post("/api/relay", await call(Keypair.random()))).status).toBe(429);
    expect((await post("/api/relay", await call(Keypair.random(), CONTRACT, "cancel"))).status).toBe(429);
    for (const method of ["submit_bid", "award", "pay", "refund_bond"]) {
      expect((await post("/api/relay", await call(Keypair.random(), CONTRACT, method))).status).toBe(200);
      expect(lanes.at(-1)).toBe("follow");
    }
    const args = [nativeToScVal(BigInt(RFQ_WITH_BIDS), { type: "u64" })];
    expect((await post("/api/relay", await call(Keypair.random(), CONTRACT, "declare_void", args))).status).toBe(200);
    expect((await post("/api/relay", await call(Keypair.random(), CONTRACT, "cancel", args))).status).toBe(200);

    // Joining private notes comes right before a bid or a payment
    const extData = nativeToScVal({ ext_amount: nativeToScVal(0n, { type: "i256" }) }, { type: { ext_amount: ["symbol"] } });
    const join = async (signer: Keypair) => (await post("/api/relay", await call(signer, POOL, "transact", [xdr.ScVal.scvVoid(), extData]))).status;
    const [stranger, supplier, buyer] = [Keypair.random(), Keypair.random(), Keypair.random()];
    expect(await join(stranger)).toBe(429);
    approved = [hex(identity.rawPublicKey())];
    expect((await post("/api/accounts", accountRequest(supplier.publicKey()))).status).toBe(200);
    expect(await join(supplier)).toBe(200);
    // An award that was refused makes nobody a party
    answer = { status: "refused" };
    await post("/api/relay", await call(buyer, CONTRACT, "award"));
    expect(await join(buyer)).toBe(429);
    answer = { status: "sent", hash: "00" };
    await post("/api/relay", await call(buyer, CONTRACT, "award"));
    expect(await join(buyer)).toBe(200);
  }, 60_000);

  it("refuses an oversized body", async () => {
    expect((await post("/api/relay", { func: "A".repeat(50_000), auth: [] })).status).toBe(413);
  });
});

describe("request documents", () => {
  const put = (hash: string, body: Uint8Array<ArrayBuffer>) => app.request(`/api/requests/${hash}`, { method: "PUT", body });
  const sha256 = (body: Uint8Array) => createHash("sha256").update(body).digest("hex");

  it("returns exactly what was saved, up to the largest size", async () => {
    const body = crypto.getRandomValues(new Uint8Array(64 * 1024));
    expect((await put(sha256(body), body)).status).toBe(200);
    const saved = await app.request(`/api/requests/${sha256(body)}`);
    expect(hex(new Uint8Array(await saved.arrayBuffer()))).toBe(hex(body));
    expect(saved.headers.get("content-type")).toBe("application/octet-stream");
  });

  it("refuses a body that is not the one its hash names, and one too large", async () => {
    expect((await put("00".repeat(32), new Uint8Array(3))).status).toBe(400);
    const large = new Uint8Array(64 * 1024 + 1);
    expect((await put(sha256(large), large)).status).toBe(413);
  });
});

describe("suppliers", () => {
  it("renews the signature of a company that asks again for a new contract", () => {
    const entry = { identity: "aa".repeat(32), name: "Acme", encryptionKey: "ab".repeat(32), signature: "old" };
    expect(store.addSupplier(entry)).toBe(true);
    expect(store.addSupplier({ ...entry, signature: "new" })).toBe(true);
    expect(store.addSupplier({ ...entry, name: "Other name", signature: "forged" })).toBe(false);
    expect(store.addSupplier({ ...entry, encryptionKey: "cd".repeat(32), signature: "forged" })).toBe(false);
    expect(store.suppliers(5, [])).toEqual([{ ...entry, signature: "new" }]);
  });

  it("lists who asked, and keeps the first request of each company", async () => {
    expect((await post("/api/suppliers", supplierRequest("Acme"))).status).toBe(200);
    expect((await post("/api/suppliers", supplierRequest("Acme"))).status).toBe(200);
    expect((await post("/api/suppliers", supplierRequest("Other name"))).status).toBe(409);
    const list = (await (await app.request("/api/suppliers")).json()) as { suppliers: { name: string }[] };
    expect(list.suppliers.map((supplier) => supplier.name)).toEqual(["Acme"]);
  });

  it("always lists the approved ones, however many others ask", async () => {
    expect((await post("/api/suppliers", supplierRequest("Acme"))).status).toBe(200);
    approved = [hex(identity.rawPublicKey())];
    for (let i = 0; i < 600; i++) {
      store.addSupplier({ identity: i.toString(16).padStart(64, "0"), name: `Company ${String(i)}`, encryptionKey: "ab".repeat(32), signature: "00" });
    }
    const list = (await (await app.request("/api/suppliers")).json()) as { suppliers: { name: string; identity: string }[] };
    expect(list.suppliers).toHaveLength(500);
    const names = list.suppliers.map(({ name }) => name);
    expect(names).toEqual(expect.arrayContaining(["Acme", "Company 599"]));
    expect(names).not.toContain("Company 0");
    // Who asked first would help to tell whose deposit is whose
    const ids = list.suppliers.map(({ identity }) => identity);
    expect(ids).toEqual([...ids].sort());
  });

  it("refuses names people cannot read and forged requests", async () => {
    for (const name of ["", " Acme", "Ac\u200bme", "Ac\nme", "a".repeat(65)]) {
      expect((await post("/api/suppliers", supplierRequest(name))).status).toBe(400);
    }
    const forged = { ...supplierRequest("Acme"), name: "Acme Inc" };
    expect((await post("/api/suppliers", forged)).status).toBe(403);
  });
});

describe("the auditor", () => {
  const supplier = "bb".repeat(32);
  const func = (contract = CONTRACT, method = "rule_mark") => {
    const args = [
      nativeToScVal(3n, { type: "u64" }),
      xdr.ScVal.scvBytes(Buffer.from(supplier, "hex")),
      xdr.ScVal.scvBool(true),
      xdr.ScVal.scvBytes(auditor.sign(rulingMessage(CONTRACT, 3, supplier, true))),
    ];
    const { body } = new Contract(contract).call(method, ...args);
    if (body.type !== "invokeHostFunction") throw new Error("not a call");
    return body.invokeHostFunctionOp.hostFunction.toXdr("base64");
  };
  const request = (call: string, signer = auditor) => ({ func: call, signature: hex(signer.sign(auditMessage(CONTRACT, call))) });

  it("has its rulings and anchors sent as it signed them", async () => {
    for (const method of ["rule_mark", "anchor"]) {
      expect((await post("/api/audit", request(func(CONTRACT, method)))).status).toBe(200);
      expect(sent.at(-1)).toEqual({ func: func(CONTRACT, method), auth: [] });
    }
  });

  it("is the only one who can spend Terna's fees on them, and on nothing else", async () => {
    const other = request(func(CONTRACT, "anchor"));
    const refused = [
      request(func(), Keypair.random()),
      { ...request(func()), signature: other.signature },
      request(func(OTHER_CONTRACT)),
      request(func(CONTRACT, "add_supplier")),
      request("AAAA"),
    ];
    for (const body of refused) expect((await post("/api/audit", body)).status).toBe(403);
    for (const body of [{}, { func: func() }, { ...request(func()), more: 1 }]) {
      expect((await post("/api/audit", body)).status).toBe(400);
    }
    expect(sent).toEqual([]);
  });

  it("stops after 100 a day for one connection", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 101; i++) statuses.push((await post("/api/audit", request(func()))).status);
    expect(statuses).toEqual([...Array<number>(100).fill(200), 429]);
  });

  it("leaves its word on a stray deposit for that supplier, and nobody else can", async () => {
    const stray = (signer = auditor, amount = 10n) => ({
      supplier,
      changeNote: "5",
      amount: amount.toString(),
      signature: hex(signer.sign(strayMessage(CONTRACT, supplier, { changeNote: 5n, amount: 10n }))),
    });
    const { changeNote, amount, signature } = stray();
    expect((await post("/api/strays", stray(Keypair.random()))).status).toBe(403);
    expect((await post("/api/strays", stray(auditor, 11n))).status).toBe(403);
    for (const wrong of ["-5", "05", "5\n", "9".repeat(78), 5]) {
      expect((await post("/api/strays", { ...stray(), changeNote: wrong })).status).toBe(400);
    }
    expect((await post("/api/strays", stray())).status).toBe(200);
    expect((await post("/api/strays", stray())).status).toBe(200);
    expect(await (await app.request(`/api/strays/${supplier}`)).json()).toEqual({ strays: [{ changeNote, amount, signature }] });
    expect(await (await app.request(`/api/strays/${"cc".repeat(32)}`)).json()).toEqual({ strays: [] });
    expect((await app.request("/api/strays/other")).status).toBe(400);
  });

  it("gets no key from this server, and gives it none", async () => {
    expect((await app.request("/api/audit")).status).toBe(404);
    for (const path of ["rulings", "anchors", "strays"]) expect((await post(`/api/audit/${path}`, {})).status).toBe(404);
  });
});

describe("the contract's history", () => {
  const event = (i: number) => ({
    id: `${String(i).padStart(19, "0")}-0000000000`,
    ledger: i,
    closedAt: "2026-01-01T00:00:00Z",
    transaction: "ab",
    topics: ["AAAA"],
    value: "AAAA",
  });
  const read = async (query = "") =>
    (await (await app.request(`/api/events${query}`)).json()) as { since: string | null; until: number | null; events: { id: string }[] };

  it("comes in pages and says how much of it is there", async () => {
    expect(await read()).toEqual({ contract: CONTRACT, since: null, until: null, events: [] });
    const all = Array.from({ length: 501 }, (_, i) => event(i));
    store.saveEvents(CONTRACT, { since: "2026-01-01T00:00:00Z", until: 501, cursor: "x" }, all);
    store.saveEvents(OTHER_CONTRACT, { since: "2025-01-01T00:00:00Z", until: 9, cursor: "x" }, [event(900)]);
    const first = await read();
    expect(first).toEqual({ contract: CONTRACT, since: "2026-01-01T00:00:00Z", until: 501, events: all.slice(0, 500) });
    expect((await read(`?after=${first.events.at(-1)?.id ?? ""}`)).events).toEqual([all[500]]);
  });

  it("finds the events about one RFQ, supplier or note, in the contract or in its pool", async () => {
    const state = { since: "2026-01-01T00:00:00Z", until: 9, cursor: "x" };
    const about = (i: number, second: string) => ({ ...event(i), topics: ["AAAA", second, "CCCC"] });
    store.saveEvents(CONTRACT, state, [event(1), about(2, "BB+/"), about(3, "DDDD"), about(4, "BB+/")]);
    store.saveEvents(POOL, { ...state, until: 8 }, [about(5, "BB+/")]);
    const ids = async (query: Record<string, string>) => {
      const { until, events } = await read(`?${new URLSearchParams(query).toString()}`);
      return [until, events.map(({ id }) => Number(id.slice(0, 19)))];
    };
    expect(await ids({ about: "BB+/" })).toEqual([9, [2, 4]]);
    expect(await ids({ about: "BB+/", after: event(2).id })).toEqual([9, [4]]);
    expect(await ids({ contract: POOL, about: "BB+/" })).toEqual([8, [5]]);
    expect(await ids({ about: "EEEE" })).toEqual([9, []]);
  });

  it("answers about no other contract, and takes nothing that is not a value of one", async () => {
    expect((await app.request(`/api/events?contract=${OTHER_CONTRACT}`)).status).toBe(404);
    for (const about of ["", "' OR 1=1", "A".repeat(200)]) {
      expect((await app.request(`/api/events?about=${encodeURIComponent(about)}`)).status).toBe(400);
    }
  });

  it("refuses a place that is not one of its own", async () => {
    for (const after of ["1", "' OR 1=1", `${event(1).id}%0A`]) {
      expect((await app.request(`/api/events?after=${encodeURI(after)}`)).status).toBe(400);
    }
  });
});

describe("the pool's history", () => {
  const ask = (method: string) => post("/bootnode/", { jsonrpc: "2.0", id: 1, method, params: {} });

  it("comes from the bootnode as it says it", async () => {
    const response = await ask("getEvents");
    expect([response.status, await response.text()]).toEqual([200, '{"result":{"events":[]}}']);
    expect(asked).toHaveLength(1);
  });

  it("passes on nothing but requests for events", async () => {
    expect((await ask("getLatestLedger")).status).toBe(400);
    expect((await post("/bootnode/", [{ method: "getEvents" }])).status).toBe(400);
    expect((await app.request("/bootnode/", { method: "POST", body: "{" })).status).toBe(400);
    expect((await post("/bootnode/", { method: "getEvents", params: "x".repeat(8 * 1024) })).status).toBe(413);
    expect(asked).toEqual([]);
  });

  it("lets no client use up what the others need", async () => {
    for (let i = 0; i < 2000; i++) expect((await ask("getEvents")).status).toBe(200);
    expect((await ask("getEvents")).status).toBe(429);
    client = "192.0.2.2";
    expect((await ask("getEvents")).status).toBe(200);
  });
});

it("says nothing about its insides when a dependency fails", async () => {
  app = createApp({
    contract: CONTRACT,
    pool: POOL,
    usdc: USDC,
    passphrase: PASSPHRASE,
    latestLedger: () => Promise.resolve(LEDGER),
    hasBids: (rfq) => Promise.resolve(rfq === RFQ_WITH_BIDS),
    store: new Store(":memory:"),
    limits: new DailyLimits(),
    sponsor: { prepare: () => Promise.reject(new Error("rpc https://node/secret")), confirm: () => Promise.resolve("retry") },
    relay: { submit: () => Promise.resolve({ status: "unknown" }) },
    auditorIdentity: hex(auditor.rawPublicKey()),
    approvedSuppliers: () => Promise.resolve([]),
    clientAddress: () => client,
    history: null,
  });
  const response = await post("/api/accounts", accountRequest());
  expect(response.status).toBe(503);
  expect(await response.text()).toBe('{"error":"unavailable"}');
});
