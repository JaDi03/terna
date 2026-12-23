import { companyId, formatUsdc, type RfqView } from "@terna/client";
import { useCallback, useState } from "react";
import { Link } from "react-router";
import { reader } from "../chain.ts";
import { useSession } from "../session/session.ts";
import { Older } from "../ui/Older.tsx";
import { PHASES } from "../ui/phase.ts";
import { useLoad } from "../ui/useLoad.ts";

const PAGE = 20;

export function RfqList() {
  const { session } = useSession();
  const [shown, setShown] = useState(PAGE);
  const load = useCallback(() => reader.latest(shown), [shown]);
  const [list, reload] = useLoad(load);
  const company = session && companyId(session);
  const rfqs = list.state === "ready" ? list.value.rfqs : [];
  const own = rfqs.filter(({ buyer, invited }) => company && (buyer === company || invited.includes(company)));
  const others = rfqs.filter((rfq) => !own.includes(rfq));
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
      {own.length > 0 && (
        <>
          <h2>Your RFQs</h2>
          <Rows rfqs={own} note={({ buyer }) => (buyer === company ? "You are the buyer" : "You are invited")} />
        </>
      )}
      {others.length > 0 && (
        <>
          {company && <h2>{own.length > 0 ? "Other RFQs" : "None of these is yours"}</h2>}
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

function Rows({ rfqs, note }: { rfqs: RfqView[]; note?: (rfq: RfqView) => string }) {
  return (
    <ul className="rows">
      {rfqs.map((rfq) => (
        <li key={rfq.id}>
          <Link to={`/rfqs/${String(rfq.id)}`} className="row">
            <span className="row__title">
              RFQ {rfq.id}
              {note && <small> {note(rfq)}</small>}
            </span>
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
