import { companyId, formatUsdc, openRequest, type RequestDocument, type RfqView } from "@terna/client";
import { useCallback, useEffect, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { reader, server } from "../chain.ts";
import { useAuditor } from "../session/auditor.ts";
import { useSession } from "../session/session.ts";
import { Fact } from "../ui/Fact.tsx";
import { Hash } from "../ui/Hash.tsx";
import { namesOf } from "../ui/names.ts";
import { PHASES } from "../ui/phase.ts";
import { RequestDetails } from "../ui/RequestDetails.tsx";
import { Sealed } from "../ui/Sealed.tsx";
import { useLoad } from "../ui/useLoad.ts";
import { BidForm } from "./BidForm.tsx";
import { NotFound } from "./NotFound.tsx";
import { OnStellar } from "./OnStellar.tsx";
import { Deposits, StrayDeposits } from "./Settlement.tsx";
import { Review } from "./Review.tsx";

/** How often to look for the signature that opens the bids. After two minutes, once a minute. */
const LOOK_MS = 5000;
const QUICK_LOOKS = 24;
const SLOW = 12;

export function RfqPublic() {
  const { id = "" } = useParams();
  return /^[1-9]\d{0,14}$/.test(id) ? <Detail key={id} id={Number(id)} /> : <NotFound />;
}

type Contents = { state: "read"; document: RequestDocument } | { state: "private" | "missing" | "not-for-you" };

/** The RFQ details, for the companies that may read it. `children` learns whether this one did. */
function Contents({ rfq, children }: { rfq: RfqView; children: (read: boolean) => ReactNode }) {
  const { session } = useSession();
  const { requestHash: hash } = rfq;
  const company = session && companyId(session);
  const takesPart = company !== null && (rfq.buyer === company || rfq.invited.includes(company));
  const load = useCallback(async (): Promise<Contents> => {
    if (!session || !takesPart) return { state: "private" };
    const body = await server.request(hash);
    if (!body) return { state: "missing" };
    const document = await openRequest(body, hash, session.encryptionSeed);
    return document ? { state: "read", document } : { state: "not-for-you" };
  }, [hash, session, takesPart]);
  const [contents, reload] = useLoad(load);

  let details;
  if (contents.state === "failed") {
    details = (
      <div className="notice" role="alert">
        <p>The RFQ details could not be opened.</p>
        <button type="button" className="button" onClick={reload}>
          Try again
        </button>
      </div>
    );
  } else if (contents.state === "ready" && contents.value.state === "read") {
    const { document } = contents.value;
    details = (
      <>
        <h2>{document.title}</h2>
        <RequestDetails document={document} />
      </>
    );
  } else if (contents.state === "ready" && contents.value.state === "private") {
    details = (
      <p className="lead">
        <Sealed label="Details sealed" /> Only the buyer, the invited suppliers and the auditor can read what is being
        bought.
      </p>
    );
  } else if (contents.state === "ready") {
    details = (
      <div className="notice" role="alert">
        <p>
          {contents.value.state === "missing"
            ? "Terna's server does not have the document of this RFQ, so nobody can read here what is being bought."
            : "The buyer did not encrypt the document of this RFQ for your company, so you cannot read what is being bought."}
        </p>
        <button type="button" className="button" onClick={reload}>
          Try again
        </button>
      </div>
    );
  }
  return (
    <>
      {details}
      {children(contents.state === "ready" && contents.value.state === "read")}
    </>
  );
}

function Detail({ id }: { id: number }) {
  const { session } = useSession();
  const { desk: auditor } = useAuditor();
  const load = useCallback(async () => {
    const [rfq, bids] = await Promise.all([reader.rfq(id), reader.bids(id)]);
    // Without the names the companies' IDs are shown
    const names = await reader.supplierNames(rfq.invited).catch(() => new Map<string, string>());
    return { rfq, bids, name: namesOf(names) };
  }, [id]);
  const [detail, reload] = useLoad(load);

  const phase = detail.state === "ready" ? detail.value.rfq.phase : null;
  const closesAt = detail.state === "ready" ? detail.value.rfq.closesAt.getTime() : 0;
  useEffect(() => {
    if (phase === "opening") {
      let looks = 0;
      const timer = setInterval(() => {
        if (++looks <= QUICK_LOOKS || looks % SLOW === 0) reload();
      }, LOOK_MS);
      return () => {
        clearInterval(timer);
      };
    }
    const left = closesAt - Date.now();
    // A longer wait does not fit in a timer; nobody keeps the page open that long
    if (phase !== "open" || left > 24 * 3600_000) return;
    const timer = setTimeout(reload, Math.max(left, 0) + 1000);
    return () => {
      clearTimeout(timer);
    };
  }, [phase, closesAt, reload]);

  if (detail.state === "loading") {
    return (
      <section className="page">
        <h1>RFQ {id}</h1>
        <p className="pending">Reading the contract on Stellar…</p>
      </section>
    );
  }
  if (detail.state === "failed") {
    return (
      <section className="page">
        <h1>RFQ {id}</h1>
        <div className="notice" role="alert">
          <p>This RFQ could not be read. It may not exist, or the Stellar network did not answer.</p>
          <button type="button" className="button" onClick={reload}>
            Try again
          </button>
          <Link to="/rfqs">See all RFQs</Link>
        </div>
      </section>
    );
  }

  const { rfq, bids, name } = detail.value;
  const { label, meaning } = PHASES[rfq.phase];
  return (
    <section className="page">
      <h1>RFQ {id}</h1>
      <p className="lead">
        <span className={`phase phase--${rfq.phase}`}>{label}</span> {meaning}
      </p>
      {auditor && (
        <p>
          <Link to={`/auditor?rfq=${String(id)}`}>Open it in your audit</Link>
        </p>
      )}
      <dl className="facts">
        <Fact label="Buyer">
          <Hash value={rfq.buyer} />
        </Fact>
        <Fact label="Quote deadline">
          <time dateTime={rfq.closesAt.toISOString()}>{rfq.closesAt.toLocaleString("en-US")}</time>
        </Fact>
        <Fact label="Security deposit">{formatUsdc(rfq.bond)} USDC</Fact>
        <Fact label="Maximum budget">{rfq.hasCeiling ? <Sealed label="Sealed" /> : "Not set"}</Fact>
        <Fact label="Winner">
          {rfq.winner ? (
            <>
              {name(rfq.winner)} <Hash value={rfq.winner} />
            </>
          ) : (
            "Not awarded"
          )}
        </Fact>
        <Fact label="Amount paid">{rfq.phase === "paid" ? <Sealed label="Paid, amount sealed" /> : "Not paid"}</Fact>
        <Fact label="RFQ document hash">
          <Hash value={rfq.requestHash} />
        </Fact>
        <Fact label="drand round that opens the quotes">
          <span className="data">{rfq.drandRound.toString()}</span>
        </Fact>
        <Fact label="drand signature, checked by the contract">
          {rfq.drandSignature ? <Hash value={rfq.drandSignature} /> : "Not sent yet"}
        </Fact>
      </dl>
      <Contents rfq={rfq}>
        {(read) =>
          session && (
            <BidForm keys={session} rfq={rfq} bidders={bids.map((bid) => bid.supplier)} readable={read} onBid={reload} />
          )
        }
      </Contents>
      {session && <Review keys={session} rfq={rfq} bids={bids} onDecided={reload} />}
      {session && <Deposits keys={session} rfq={rfq} bids={bids} onTaken={reload} />}
      {session && <StrayDeposits keys={session} rfq={rfq} />}
      <h2>
        Quotes: {bids.length} of {rfq.invited.length} invited
      </h2>
      {bids.length === 0 ? (
        <p>{rfq.phase === "open" ? "No quotes yet." : "No quotes were submitted."}</p>
      ) : (
        <ul className="rows">
          {bids.map((bid) => (
            <li key={bid.supplier} className="row row--bid">
              <span>
                {name(bid.supplier)} <Hash value={bid.supplier} />
              </span>
              <span>
                Commitment <Hash value={bid.commitment} />
              </span>
              <Sealed label="Price sealed" />
            </li>
          ))}
        </ul>
      )}
      {/* A new phase, quote or deposit is a new step to show */}
      <OnStellar key={[rfq.phase, ...bids.map(({ bond }) => bond)].join()} rfq={rfq} name={name} />
    </section>
  );
}
