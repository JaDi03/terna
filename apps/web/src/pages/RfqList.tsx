import { companyId, formatUsdc, type RfqView } from "@terna/client";
import { useCallback, useState } from "react";
import { Link } from "react-router";
import { reader } from "../chain.ts";
import { useSession } from "../session/session.ts";
import { Older } from "../ui/Older.tsx";
import { PHASES } from "../ui/phase.ts";
import { byRole } from "../ui/roles.ts";
import { useLoad } from "../ui/useLoad.ts";

const PAGE = 20;

export function RfqList() {
  const { session } = useSession();
  const [shown, setShown] = useState(PAGE);
  const load = useCallback(() => reader.latest(shown), [shown]);
  const [list, reload] = useLoad(load);
  const company = session && companyId(session);
  const rfqs = list.state === "ready" ? list.value.rfqs : [];
  const { buying, invited, others } = byRole(rfqs, company);
  return (
    <section className="page">
      <h1>Requests for quotation</h1>
      <p className="lead">
        <Link className="button button--primary" to="/rfqs/new">
          Create RFQ
        </Link>
      </p>
      {list.state === "loading" && <p className="pending">Reading the contract on Stellar…</p>}
      {list.state === "failed" && (
        <div className="notice" role="alert">
          <p>The Stellar network did not answer. Nothing is lost: the RFQs are on chain.</p>
          <button type="button" className="button" onClick={reload}>
            Try again
          </button>
        </div>
      )}
      {list.state === "ready" && list.value.total === 0 && <p className="lead">No RFQ has been created yet.</p>}
      {buying.length > 0 && (
        <>
          <h2>You are buying</h2>
          <Rows rfqs={buying} />
        </>
      )}
      {invited.length > 0 && (
        <>
          <h2>You are invited to quote</h2>
          <Rows rfqs={invited} />
        </>
      )}
      {others.length > 0 && (
        <>
          {company && <h2>{buying.length + invited.length > 0 ? "Other RFQs" : "None of these is yours"}</h2>}
          <Rows rfqs={others} />
        </>
      )}
      {list.state === "ready" && (
        <Older
          shown={rfqs.length}
          total={list.value.total}
          onMore={() => {
            setShown((n) => n + PAGE);
          }}
        />
      )}
    </section>
  );
}

function Rows({ rfqs }: { rfqs: RfqView[] }) {
  return (
    <ul className="rows">
      {rfqs.map((rfq) => (
        <li key={rfq.id}>
          <Link to={`/rfqs/${String(rfq.id)}`} className="row">
            <span className="row__title">RFQ {rfq.id}</span>
            <span>
              {rfq.bidCount} of {rfq.invited.length} quotes
            </span>
            <span className="data">{formatUsdc(rfq.bond)} USDC deposit</span>
            <time dateTime={rfq.closesAt.toISOString()}>{rfq.closesAt.toLocaleString("en-US")}</time>
            <span className={`phase phase--${rfq.phase}`}>{PHASES[rfq.phase].label}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
