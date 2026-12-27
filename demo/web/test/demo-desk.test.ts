import { encode } from "@terna/demo-server/wire";
import { beforeEach, expect, it, vi } from "vitest";
import { demoDesk } from "../src/demo-desk.ts";

const TOKEN = "ab".repeat(32);
const HASH = "cd".repeat(32);
const audit = { rfq: { id: 9, requestHash: HASH, bond: 10_000_000n, closesAt: new Date("2026-01-01T00:00:00Z") }, names: new Map([["a", "A"]]), files: null };
const document = { title: "PDUs", quantity: "3", specifications: "", delivery: "" };

/** Every request, as "METHOD path". The servers are stand-ins. */
let asked: string[];
let answers: Record<string, () => Response>;
const fetched = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
vi.stubGlobal("fetch", fetched);

beforeEach(() => {
  asked = [];
  answers = {
    "GET /demo/audits/9": () => new Response(encode(audit)),
    [`GET /api/requests/${HASH}`]: () => new Response(Uint8Array.of(1, 2, 3)),
    "POST /demo/audits/9/request": () => Response.json(document),
    "POST /demo/audits/9/anchor": () => Response.json({ status: "sent", hash: "00" }),
  };
  fetched.mockReset().mockImplementation((url, init) => {
    const call = `${init?.method ?? "GET"} ${url}`;
    asked.push(call);
    return Promise.resolve(answers[call]?.() ?? new Response(null, { status: 404 }));
  });
});

it("gives the page an audit as the demo's server read it", async () => {
  expect(await demoDesk(TOKEN).audit(9)).toEqual(audit);
});

it("has the request opened as part of its RFQ, and says when it cannot", async () => {
  const desk = demoDesk(TOKEN);
  expect(await desk.request(HASH)).toBeNull();
  await desk.audit(9);
  expect(await desk.request(HASH)).toEqual(document);
  answers["POST /demo/audits/9/request"] = () => new Response(null, { status: 404 });
  expect(await desk.request(HASH)).toBeNull();
  expect(asked.some((call) => call.includes(TOKEN))).toBe(false);
});

it("signs with the loan and sends only the fingerprints", async () => {
  const files = { report: "every price", record: "", reportHash: HASH, recordHash: HASH };
  expect(await demoDesk(TOKEN).anchor(9, files)).toEqual({ status: "sent", hash: "00" });
  const [, init] = fetched.mock.calls[0] ?? [];
  expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
  expect(JSON.parse(init?.body as string)).toEqual({ reportHash: HASH, recordHash: HASH });
});

it("tells a limit from a server that is down", async () => {
  answers["GET /demo/audits/9"] = () => new Response(null, { status: 429 });
  await expect(demoDesk(TOKEN).audit(9)).rejects.toMatchObject({ problem: "limit" });
  answers["GET /demo/audits/9"] = () => new Response(null, { status: 503 });
  await expect(demoDesk(TOKEN).audit(9)).rejects.toMatchObject({ problem: "unavailable" });
  answers["POST /demo/audits/9/anchor"] = () => new Response(null, { status: 401 });
  await expect(demoDesk(TOKEN).anchor(9, { reportHash: HASH, recordHash: HASH })).rejects.toMatchObject({ problem: "refused" });
});
