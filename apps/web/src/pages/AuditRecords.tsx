import type { AuditAnswer, AuditFiles, RfqReader } from "@terna/client";
import { useState } from "react";
import { Link } from "react-router";
import { caller, reader, transactionUrl } from "../chain.ts";
import type { AuditorDesk } from "../session/auditor.ts";
import { Fact } from "../ui/Fact.tsx";
import { Hash } from "../ui/Hash.tsx";
import { explain } from "../ui/problems.ts";
import { save } from "../ui/save.ts";
import { Stages } from "../ui/Stages.tsx";
import { until } from "../ui/until.ts";

const REFUSALS: Record<Exclude<AuditAnswer["status"], "sent">, string> = {
  mismatch: "The RFQ changed since these files were written, so nothing was signed. Reload the page to read it again.",
  "not-waiting": "There is nothing new to sign. Reload the page to see what is on Stellar.",
  refused: "The contract did not accept the files. Nothing changed. Try again.",
  unknown: "Stellar has not confirmed the files yet. Reload the page in two minutes to see if they went through.",
};

const STAGES = { checking: "Writing the files again and signing", confirming: "Waiting for Stellar to confirm" };

interface Props {
  id: number;
  files: AuditFiles;
  anchored: Awaited<ReturnType<RfqReader["anchored"]>>;
  desk: AuditorDesk;
  onAnchored: () => void;
}

/** The two files of a finished audit, and the signature that ties them to the contract. */
export function AuditRecords({ id, files, anchored, desk, onAnchored }: Props) {
  const [stage, setStage] = useState<keyof typeof STAGES | null>(null);
  const [problem, setProblem] = useState("");
  const [transaction, setTransaction] = useState("");
  const matches = (last: Props["anchored"]) =>
    last?.reportHash === files.reportHash && last.recordHash === files.recordHash;

  const anchor = async () => {
    setProblem("");
    setStage("checking");
    try {
      const answer = await desk.anchor(id, files);
      if (answer.status !== "sent") {
        setProblem(REFUSALS[answer.status]);
        return;
      }
      setTransaction(answer.hash);
      setStage("confirming");
      const end = await until(async () => matches(await reader.anchored(id)), () => caller.hasFailed(answer.hash));
      if (end === "done") onAnchored();
      else setProblem(REFUSALS[end]);
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setStage(null);
    }
  };

  let action;
  if (matches(anchored)) {
    action = (
      <p>
        Signed by the auditor and on Stellar. Anyone with one of these files can{" "}
        <Link to="/verify">verify that nothing in it was changed</Link>.
      </p>
    );
  }
  else if (!desk.canSign) action = <p>Load your auditor file to sign them. A view key alone cannot sign.</p>;
  else if (stage) action = <Stages labels={STAGES} now={stage} />;
  else {
    action = (
      <button type="button" className="button button--primary" onClick={() => void anchor()}>
        Sign and publish the fingerprints
      </button>
    );
  }
  return (
    <section className="section">
      <h3>Report and public record</h3>
      <p>
        The report has every price and is for the auditor only. The record says who took part, who won, any award
        proof the contract checked and the verdict, without prices or amounts. Only their fingerprints go on Stellar.
      </p>
      <dl className="facts">
        <Fact label="Confidential report"><Hash value={files.reportHash} /></Fact>
        <Fact label="Public record"><Hash value={files.recordHash} /></Fact>
      </dl>
      <div className="actions">
        <button type="button" className="button" onClick={() => { save(`terna-rfq-${String(id)}-report-confidential.json`, files.report, "application/json"); }}>
          Download the confidential report
        </button>
        <button type="button" className="button" onClick={() => { save(`terna-rfq-${String(id)}-record.json`, files.record, "application/json"); }}>
          Download the public record
        </button>
      </div>
      {anchored && !matches(anchored) && (
        <p>An earlier version is on Stellar. Something changed after it was signed, so these files replace it.</p>
      )}
      {action}
      {transaction && (
        <p>
          <a href={transactionUrl(transaction)} target="_blank" rel="noreferrer">
            View transaction
          </a>
        </p>
      )}
      <p className="problem" role="alert">
        {problem}
      </p>
    </section>
  );
}
