import { rfqHistory, type RfqHistory, type RfqStep, type RfqView } from "@terna/client";
import { useCallback } from "react";
import { Link } from "react-router";
import { network } from "../chain.ts";
import { purchase } from "../ui/example.ts";
import { TransactionLink } from "../ui/TransactionLink.tsx";
import { useLoad } from "../ui/useLoad.ts";

const STEPS: Record<RfqStep["kind"], (name: string) => string> = {
  created: () => "RFQ created",
  quoted: (name) => `Sealed quote from ${name}`,
  opened: () => "Quotes opened with the drand signature",
  awarded: () => "Award proof checked, winner recorded",
  void: () => "Closed without a winner",
  cancelled: () => "Cancelled by the buyer",
  ruled: (name) => `Auditor's ruling on the quote of ${name}`,
  paid: () => "Private payment to the winner",
  refunded: (name) => `Deposit returned to ${name}`,
  slashed: () => "Deposit of an invalid quote paid to the buyer",
  signed: () => "Audit signed by the auditor",
};

/** The proof the contract checked, and every step of the RFQ with its transaction. */
export function OnStellar({ rfq, name }: { rfq: RfqView; name: (id: string) => string }) {
  const { id } = rfq;
  const load = useCallback(() => rfqHistory(network, id), [id]);
  const [history, reload] = useLoad(load);
  const award = history.state === "ready" ? history.value.steps.find(({ kind }) => kind === "awarded") : undefined;

  return (
    <>
      {rfq.winner && (
        <>
          <h2>Award proof</h2>
          <p className="lead">
            Verified by the contract. This zero-knowledge proof shows that the winner has the lowest price of the quotes
            the buyer did not mark invalid{rfq.hasCeiling && ", within the maximum budget"}. It reveals no price, and
            without it the contract does not record a winner.{" "}
            {award && <TransactionLink hash={award.transaction} of="the award proof" />}
          </p>
        </>
      )}
      <h2>Every step on Stellar</h2>
      {history.state === "loading" && <p className="pending">Reading the transactions…</p>}
      {history.state === "failed" && (
        <div className="notice" role="alert">
          <p>The transactions could not be read. The rest of this page is up to date.</p>
          <button type="button" className="button" onClick={reload}>
            Try again
          </button>
        </div>
      )}
      {history.state === "ready" && <Steps id={id} history={history.value} name={name} />}
    </>
  );
}

export function Steps({ id, history, name }: { id: number; history: RfqHistory; name: (id: string) => string }) {
  const { steps, complete, copied } = history;
  return (
    <>
      {!complete && (
        <p className="lead">
          Some steps are missing here. Stellar's public nodes keep them for about 7 days, and Terna's server does not have
          a full copy.
        </p>
      )}
      {complete && copied && (
        <p className="lead">
          Stellar's public nodes keep this list for about 7 days. The older steps come from the copy Terna's server keeps,
          and each link opens the transaction itself.
        </p>
      )}
      {steps.length > 0 && (
        <ol className="rows">
          {steps.map(({ kind, supplier, transaction, at }) => {
            const step = STEPS[kind](supplier ? name(supplier) : "");
            return (
              <li key={`${transaction}/${kind}/${supplier ?? ""}`} className="row row--step">
                <span>{step}</span>
                <time dateTime={at.toISOString()}>{at.toLocaleString("en-US")}</time>
                <TransactionLink hash={transaction} of={step} />
              </li>
            );
          })}
        </ol>
      )}
      {steps.some(({ kind }) => kind === "signed") && (
        <p>
          {purchase?.rfq === id ? (
            <Link to={`/verify?rfq=${String(id)}`}>Verify the audit record of this RFQ</Link>
          ) : (
            <Link to="/verify">Verify an audit record</Link>
          )}
        </p>
      )}
    </>
  );
}
