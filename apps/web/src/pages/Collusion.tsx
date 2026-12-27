import { findCollusion, type AlertKind } from "@terna/client";
import { useCallback } from "react";
import { Link } from "react-router";
import { reader } from "../chain.ts";
import type { AuditorDesk } from "../session/auditor.ts";
import { namesOf } from "../ui/names.ts";
import { useLoad } from "../ui/useLoad.ts";

const list = new Intl.ListFormat("en-US");

const ALERTS: Record<AlertKind, (names: string[]) => string> = {
  "same-price": (names) => `${list.format(names)} quoted exactly the same price.`,
  "same-gap": (names) => `The prices of ${list.format(names)} are always the same distance apart.`,
  "always-loses": ([winner = "", loser = ""]) => `${loser} always loses when ${winner} takes part, and ${winner} always wins.`,
  rotation: (names) => `${list.format(names)} take turns to win against the same rivals.`,
};

/** Patterns among the latest closed RFQs, which no single RFQ shows. */
export function Collusion({ desk, limit }: { desk: AuditorDesk; limit: number }) {
  const load = useCallback(async () => {
    const rfqs = await desk.prices(limit);
    const found = findCollusion(rfqs);
    const name = namesOf(await reader.supplierNames([...new Set(found.flatMap(({ suppliers }) => suppliers))]));
    const alerts = found.map((alert) => ({ ...alert, text: ALERTS[alert.kind](alert.suppliers.map(name)) }));
    return { read: rfqs.length, alerts };
  }, [desk, limit]);
  const [found, reload] = useLoad(load);

  return (
    <section>
      <h2>Collusion alerts</h2>
      {found.state === "loading" && <p className="pending">Comparing the prices of the closed RFQs…</p>}
      {found.state === "failed" && (
        <div className="notice" role="alert">
          <p>The quotes could not be compared. Check your connection and try again.</p>
          <button type="button" className="button" onClick={reload}>
            Try again
          </button>
        </div>
      )}
      {found.state === "ready" && found.value.alerts.length === 0 && (
        <p>
          {found.value.read === 0
            ? "Alerts appear here once RFQs with quotes close."
            : `No pattern found. Closed RFQs compared: ${String(found.value.read)}.`}
        </p>
      )}
      {found.state === "ready" && found.value.alerts.length > 0 && (
        <>
          <p>An alert is a reason to ask, not proof.</p>
          <ul className="findings">
            {found.value.alerts.map(({ kind, suppliers, rfqs, text }) => (
              <li key={`${kind}/${suppliers.join("/")}/${rfqs.join("/")}`}>
                {text} See{" "}
                {rfqs.map((id, i) => (
                  <span key={id}>
                    {i > 0 && ", "}
                    <Link to={`/auditor?rfq=${String(id)}`}>RFQ {id}</Link>
                  </span>
                ))}
                .
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
