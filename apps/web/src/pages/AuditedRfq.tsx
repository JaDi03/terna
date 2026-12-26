import {
  askOne,
  auditFromChain,
  auditorEncryptionSeed,
  formatUsdc,
  openRequest,
  rulingEnds,
  type AuditedBid,
  type AuditAnswer,
  type AuditorKeys,
  type FindingKind,
  type PoolPayment,
  type RfqView,
  type SigningKeys,
  type Verdict,
} from "@terna/client";
import { useCallback, useState } from "react";
import { Link } from "react-router";
import { auditSigner, caller, reader, server, transactionUrl } from "../chain.ts";
import { Fact } from "../ui/Fact.tsx";
import { Hash } from "../ui/Hash.tsx";
import { namesOf } from "../ui/names.ts";
import { explain } from "../ui/problems.ts";
import { RequestDetails } from "../ui/RequestDetails.tsx";
import { Stages } from "../ui/Stages.tsx";
import { until } from "../ui/until.ts";
import { useLoad } from "../ui/useLoad.ts";
import { AuditedStrays } from "./AuditedStrays.tsx";
import { AuditRecords } from "./AuditRecords.tsx";

const VERDICTS: Record<Verdict, { label: string; meaning: string }> = {
  pass: { label: "PASS", meaning: "The buyer did what the quotes support, and nothing is left to pay." },
  fraud: { label: "FRAUD DETECTED", meaning: "The buyer did something the quotes do not support." },
  undecided: { label: "Not decided yet", meaning: "The verdict comes once the buyer awards, closes or cancels the RFQ." },
  unpaid: { label: "Waiting for payment", meaning: "The award is right so far. The buyer has not paid the winner yet." },
  incomplete: {
    label: "Cannot be certified",
    meaning: "Something the verdict depends on can no longer be read, such as how this RFQ was decided or paid.",
  },
};

const FINDINGS: Record<FindingKind, (name: string) => string> = {
  "false-mark": (name) => `The buyer marked the quote of ${name} as invalid, but it is valid.`,
  "unmarked-invalid": (name) => `The quote of ${name} is invalid, but the buyer let it count.`,
  "not-lowest": (name) => `${name} won without the lowest valid quote.`,
  unpaid: (name) => `${name} won, and 14 days after the quote deadline it has not been paid.`,
  "cancelled-after-close": () => "The buyer cancelled when the prices could already be read.",
  "expired-with-valid-bids": () => "The buyer let the RFQ expire with valid quotes, when the prices could already be read.",
};

const REFUSALS: Record<Exclude<AuditAnswer["status"], "sent">, string> = {
  mismatch: "The quote no longer gives the answer shown here, so nothing was signed. Reload the page to check it again.",
  "not-waiting": "This mark no longer waits for a ruling. Reload the page to see where it stands.",
  refused: "The contract did not accept the ruling. Nothing changed. Try again.",
  unknown: "Stellar has not confirmed the ruling yet. Reload the page in two minutes to see if it went through.",
};

const STAGES = { checking: "Checking the quote again and signing", confirming: "Waiting for Stellar to confirm" };

interface Props {
  id: number;
  keys: AuditorKeys;
}

export function AuditedRfq({ id, keys }: Props) {
  const { viewKey } = keys;
  const load = useCallback(async () => {
    const [audit, anchored] = await Promise.all([askOne(reader.nodes, (node) => auditFromChain(node.network, node, viewKey, id)), reader.anchored(id)]);
    return { ...audit, anchored, name: namesOf(audit.names) };
  }, [id, viewKey]);
  const [audit, reload] = useLoad(load);
  const [ruling, setRuling] = useState("");
  const back = <Link to="/auditor">All RFQs</Link>;

  if (audit.state === "loading") {
    return (
      <>
        <h2>RFQ {id}</h2>
        <p className="pending">Opening the quotes…</p>
      </>
    );
  }
  if (audit.state === "failed") {
    return (
      <>
        <h2>RFQ {id}</h2>
        <div className="notice" role="alert">
          <p>This RFQ could not be audited. It may not exist, or the Stellar network did not answer.</p>
          <button type="button" className="button" onClick={reload}>
            Try again
          </button>
          {back}
        </div>
      </>
    );
  }
  const { rfq, result, payment, ceiling, files, anchored, name } = audit.value;
  const { label, meaning } = VERDICTS[result.verdict];
  const waiting = result.bids.filter(({ bond }) => bond === "Invalid");
  return (
    <>
      <h2>RFQ {id}</h2>
      <p className={`verdict verdict--${result.verdict}`}>{label}</p>
      <p className="lead">{meaning}</p>
      {result.findings.length > 0 && (
        <ul className="findings">
          {result.findings.map(({ kind, supplier }) => (
            <li key={`${kind}/${supplier ?? ""}`}>{FINDINGS[kind](supplier ? name(supplier) : "")}</li>
          ))}
        </ul>
      )}
      <Requested hash={rfq.requestHash} viewKey={viewKey} />
      <h3>Quotes</h3>
      {rfq.hasCeiling && rfq.drandSignature && (
        <p>
          {ceiling ? (
            <>
              The buyer's maximum budget: <span className="data">{formatUsdc(ceiling.amount)} USDC</span>
            </>
          ) : (
            "The buyer's maximum budget does not open."
          )}
        </p>
      )}
      {result.bids.length === 0 ? (
        <p>{rfq.drandSignature ? "No quotes were submitted." : "The quotes are still sealed."}</p>
      ) : (
        <ul className="rows">
          {result.bids.map((bid) => (
            <li key={bid.supplier} className="row row--review">
              <span>
                {name(bid.supplier)} <Hash value={bid.supplier} />
              </span>
              <span className="data">{bid.secret ? `${formatUsdc(bid.secret.price)} USDC` : "Does not open"}</span>
              <span>{standing(bid, rfq, ceiling?.amount)}</span>
            </li>
          ))}
        </ul>
      )}
      {waiting.map((bid) => (
        <Rule key={bid.supplier} rfq={rfq} bid={bid} name={name(bid.supplier)} keys={keys} onSent={setRuling} onRuled={reload} />
      ))}
      {ruling && (
        <p>
          Last ruling:{" "}
          <a href={transactionUrl(ruling)} target="_blank" rel="noreferrer">
            View transaction
          </a>
        </p>
      )}
      {rfq.winner && <Payment rfq={rfq} payment={payment} winner={name(rfq.winner)} />}
      {files && <AuditRecords id={id} files={files} anchored={anchored} keys={keys} onAnchored={reload} />}
      <AuditedStrays rfq={rfq} keys={keys} name={name} />
      <p>{back}</p>
    </>
  );
}

/** What was bought, from the document the buyer also encrypted for the auditor. */
function Requested({ hash, viewKey }: { hash: string; viewKey: string }) {
  const load = useCallback(async () => {
    const body = await server.request(hash);
    return body && (await openRequest(body, hash, await auditorEncryptionSeed(viewKey)));
  }, [hash, viewKey]);
  const [request, reload] = useLoad(load);

  if (request.state === "loading") return null;
  return (
    <section className="section">
      <h3>{request.state === "ready" && request.value ? request.value.title : "What was bought"}</h3>
      {request.state === "ready" && request.value && <RequestDetails document={request.value} />}
      {request.state === "ready" && !request.value && (
        <p>Terna's server does not have this document, or the buyer did not encrypt it for you.</p>
      )}
      {request.state === "failed" && (
        <p>
          The document could not be opened.{" "}
          <button type="button" className="link" onClick={reload}>
            Try again
          </button>
        </p>
      )}
    </section>
  );
}

function Payment({ rfq, payment, winner }: { rfq: RfqView; payment: PoolPayment | null; winner: string }) {
  if (!payment) {
    return (
      <section className="section">
        <h3>Payment</h3>
        <p>
          {rfq.phase === "paid"
            ? "The contract says it is paid, but the network no longer shows the payment."
            : `No payment to ${winner} is in the pool yet.`}
        </p>
      </section>
    );
  }
  return (
    <section className="section">
      <h3>Payment</h3>
      <dl className="facts">
        <Fact label="Paid to">{winner}</Fact>
        <Fact label="Amount">{formatUsdc(payment.amount)} USDC</Fact>
        <Fact label="Date"><time dateTime={payment.at.toISOString()}>{payment.at.toLocaleString("en-US")}</time></Fact>
      </dl>
      <p>
        Read from the pool with your view key. It is exactly the winning quote: same price, same supplier.
        {rfq.phase !== "paid" && " It reached the supplier without going through the RFQ contract."}{" "}
        <a href={transactionUrl(payment.transaction)} target="_blank" rel="noreferrer">
          View transaction
        </a>
      </p>
    </section>
  );
}

function standing({ supplier, standing, marked, secret }: AuditedBid, rfq: RfqView, maximum?: bigint): string {
  const own = standing === "invalid" ? "Invalid" : standing === "removed" ? "Valid, supplier removed" : "Valid";
  if (rfq.winner === supplier) return `${own}, winner`;
  if (marked) return `${own}, marked invalid`;
  return maximum !== undefined && secret && secret.price > maximum ? `${own}, over the maximum` : own;
}

interface RuleProps {
  rfq: RfqView;
  bid: AuditedBid;
  name: string;
  keys: AuditorKeys;
  onSent: (transaction: string) => void;
  onRuled: () => void;
}

/** One mark that waits for the auditor. The page works the answer out; the person sends it. */
function Rule({ rfq, bid, name, keys, onSent, onRuled }: RuleProps) {
  const { viewKey, identity } = keys;
  const [stage, setStage] = useState<keyof typeof STAGES | null>(null);
  const [problem, setProblem] = useState("");
  const upheld = bid.standing === "invalid";
  const amount = formatUsdc(rfq.bond);
  const ends = rulingEnds(rfq);

  const rule = async (signer: SigningKeys) => {
    setProblem("");
    setStage("checking");
    try {
      const answer = await auditSigner.rule(signer, rfq.id, bid.supplier, upheld);
      if (answer.status !== "sent") {
        setProblem(REFUSALS[answer.status]);
        return;
      }
      onSent(answer.hash);
      setStage("confirming");
      const ruled = async () =>
        (await reader.bids(rfq.id)).find(({ supplier }) => supplier === bid.supplier)?.bond !== "Invalid";
      const end = await until(ruled, () => caller.hasFailed(answer.hash));
      if (end === "done") onRuled();
      else setProblem(REFUSALS[end]);
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setStage(null);
    }
  };

  let action;
  if (new Date() >= ends) {
    action = <p>The time to rule on this mark is over. The supplier can take its deposit back.</p>;
  } else if (!identity) {
    action = <p>Load your auditor file to sign this ruling. A view key alone cannot sign.</p>;
  } else if (stage) {
    action = <Stages labels={STAGES} now={stage} />;
  } else {
    action = (
      <button type="button" className="button button--primary" onClick={() => void rule({ viewKey, identity })}>
        {upheld ? "Confirm the mark" : "Reject the mark"}
      </button>
    );
  }
  return (
    <section className="form">
      <h3>Mark on the quote of {name}</h3>
      <p>
        {upheld
          ? `The quote is invalid, so the buyer was right. Its ${amount} USDC deposit goes to the buyer.`
          : `The quote is valid, so the mark is false. Its ${amount} USDC deposit goes back to ${name}.`}{" "}
        This cannot be changed. Without a ruling by {ends.toLocaleString("en-US")}, the deposit goes back to the supplier.
      </p>
      {action}
      <p className="problem" role="alert">
        {problem}
      </p>
    </section>
  );
}
