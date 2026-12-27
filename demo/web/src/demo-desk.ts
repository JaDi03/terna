import { ServerError, type AuditAnswer, type FullAudit, type PricedRfq, type RequestDocument, type RfqView } from "@terna/client";
import { decode } from "@terna/demo-server/wire";
import { server } from "@terna/web/chain.ts";
import type { AuditorDesk } from "@terna/web/session/auditor.ts";
import { ask, post } from "./api.ts";

const read = async (path: string): Promise<unknown> => decode(await (await ask(path)).text());

/** The auditor's desk of the tour. The keys stay on the demo's server, which only opens and signs RFQs of the tour. */
export function demoDesk(token: string): AuditorDesk {
  /** Which RFQ each request belongs to: the demo's server opens it only as part of one. */
  const rfqs = new Map<string, number>();
  const sign = async (id: number, action: string, body: unknown): Promise<unknown> =>
    (await post(`/audits/${String(id)}/${action}`, token, body)).json();
  return {
    canSign: true,
    latest: async () => (await read("/audits")) as { total: number; rfqs: RfqView[] },
    audit: async (id) => {
      const audit = (await read(`/audits/${String(id)}`)) as FullAudit;
      rfqs.set(audit.rfq.requestHash, id);
      return audit;
    },
    request: async (hash) => {
      const id = rfqs.get(hash);
      const body = await server.request(hash);
      if (id === undefined || !body) return null;
      const response = await ask(`/audits/${String(id)}/request`, { method: "POST", body }, [404]);
      return response.ok ? ((await response.json()) as RequestDocument) : null;
    },
    prices: async () => (await read("/prices")) as PricedRfq[],
    rule: async (id, supplier, upheld) => (await sign(id, "rule", { supplier, upheld })) as AuditAnswer,
    anchor: async (id, { reportHash, recordHash }) => (await sign(id, "anchor", { reportHash, recordHash })) as AuditAnswer,
    confirmStray: async (id, supplier, { changeNote, amount }) => {
      const answer = await sign(id, "stray", { supplier, changeNote: changeNote.toString(), amount: amount.toString() });
      if (typeof answer !== "object" || answer === null || !("confirmed" in answer)) throw new ServerError("unavailable");
      return answer.confirmed === true;
    },
  };
}
