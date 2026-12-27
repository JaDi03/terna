import { checkRecord, WitnessError, type RecordCheck } from "@terna/client";
import { useCallback, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { network, reader } from "../chain.ts";
import { purchase, recordFile, recordUrl } from "../ui/example.ts";
import { Fact } from "../ui/Fact.tsx";
import { Hash } from "../ui/Hash.tsx";
import { TransactionLink } from "../ui/TransactionLink.tsx";
import { useLoad } from "../ui/useLoad.ts";

/** Many times the largest record. A longer file is not one. */
const MOST_BYTES = 1024 * 1024;

const OUTCOMES = {
  awarded: "Awarded",
  void: "No award",
  cancelled: "Cancelled by the buyer",
  expired: "The buyer let it expire",
} as const;

const PROVES = {
  "winner-is-lowest": "The winner has the lowest price",
  "winner-is-lowest-within-maximum": "The winner has the lowest price, within the maximum budget",
  "none-within-maximum": "No quote was within the maximum budget",
} as const;

type Read = () => Promise<Uint8Array<ArrayBuffer>>;

const readExample: Read = async () => {
  const response = await fetch(recordUrl);
  if (!response.ok) throw new Error("the record did not load");
  return new Uint8Array(await response.arrayBuffer());
};

const readChosen = (file: File): Read => async () =>
  new Uint8Array(file.size > MOST_BYTES ? new ArrayBuffer(0) : await file.arrayBuffer());

/** Checks a public record or a confidential report against the hash the auditor signed. The file stays in the browser. */
export function Verify() {
  const [params] = useSearchParams();
  const asked = purchase !== null && params.get("rfq") === String(purchase.rfq);
  const [chosen, setChosen] = useState<{ read: Read; name: string; turn: number } | null>(
    asked ? { read: readExample, name: recordFile, turn: 0 } : null,
  );
  const choose = (read: Read, name: string) => {
    setChosen((last) => ({ read, name, turn: (last?.turn ?? 0) + 1 }));
  };

  return (
    <section className="page">
      <h1>Verify an audit record</h1>
      <p className="lead">
        When a purchase ends, the auditor signs a public record of it, and the record's hash goes on Stellar. Choose a
        record, and this page checks that it is the one the auditor signed, with nothing changed.
      </p>
      {purchase && (
        <div className="actions">
          <button type="button" className="button button--primary" onClick={() => { choose(readExample, recordFile); }}>
            Verify the record of RFQ {purchase.rfq}
          </button>
          <a className="button" href={recordUrl} download={recordFile}>
            Download that record
          </a>
        </div>
      )}
      <div className="form">
        <label>
          {purchase ? "Or choose a file you were given" : "Choose a file you were given"}
          <input
            type="file"
            accept=".json,application/json"
            onChange={(event) => {
              const file = event.target.files?.[0];
              // Choosing the same file again must check it again
              event.target.value = "";
              if (file) choose(readChosen(file), file.name);
            }}
          />
          <small>
            A public record, or an auditor's confidential report. The file never leaves this device. To see it fail, change
            one letter of the record you downloaded and choose it here.
          </small>
        </label>
      </div>
      <div aria-live="polite">{chosen && <Checked key={chosen.turn} read={chosen.read} name={chosen.name} />}</div>
    </section>
  );
}

function Checked({ read, name }: { read: Read; name: string }) {
  const load = useCallback(async (): Promise<RecordCheck | "disagree"> => {
    try {
      return await checkRecord(network, reader, await read());
    } catch (error) {
      if (error instanceof WitnessError) return "disagree";
      throw error;
    }
  }, [read]);
  const [check, reload] = useLoad(load);

  if (check.state === "loading") return <p className="pending">Asking two Stellar nodes about {name}…</p>;
  if (check.state === "failed" || check.value === "disagree") {
    return (
      <div className="notice" role="alert">
        <p>
          {check.state === "failed"
            ? "The file could not be checked, because it could not be read or Stellar did not answer."
            : "Two Stellar nodes have to say the same, and they did not. This says nothing about the file."}
        </p>
        <button type="button" className="button" onClick={reload}>
          Check it again
        </button>
      </div>
    );
  }
  return <Result check={check.value} name={name} />;
}

export function Result({ check, name }: { check: RecordCheck; name: string }) {
  if (check.state === "not-a-record") {
    return (
      <>
        <h2>Not an audit record</h2>
        <p className="lead">{name} is not a file that Terna's auditor writes, or it is damaged.</p>
      </>
    );
  }
  if (check.state === "other-contract") {
    return (
      <>
        <h2>Record of another contract</h2>
        <p className="lead">{name} says it belongs to another contract or network, so this page cannot check it.</p>
      </>
    );
  }
  if (check.state === "unsigned") {
    return (
      <>
        <h2>Nothing signed yet</h2>
        <p className="lead">The auditor has not signed any record of RFQ {check.rfq}. Do not rely on {name}.</p>
      </>
    );
  }
  if (check.state === "changed") {
    return (
      <>
        <p className="verdict verdict--fraud">Not the signed file</p>
        <p className="lead">
          {name} is not what the auditor signed for RFQ {check.rfq}. Someone changed it, or the auditor signed a newer
          version later. Do not rely on what it says.
        </p>
        <dl className="facts">
          <Fact label="Hash of this file"><Hash value={check.hash} /></Fact>
          <Fact label="Hash on Stellar"><Hash value={check.signed} /></Fact>
        </dl>
      </>
    );
  }
  const { record, hash, confidential } = check;
  const { rfq, decision, awardProof, payment, quotes, verdict } = record;
  const winner = quotes.find(({ supplier }) => supplier === record.winner);
  return (
    <>
      <p className="verdict verdict--pass">Authentic</p>
      <p className="lead">
        {name} is exactly the file the auditor signed for RFQ {rfq}, and its hash is on Stellar.
        {confidential && " It is the confidential report, with every price: share it only with who may read them."}
      </p>
      <dl className="facts">
        <Fact label="The auditor's verdict">
          <span className={`phase phase--${verdict === "PASS" ? "paid" : "void"}`}>{verdict}</span>
        </Fact>
        <Fact label="Winner">
          {record.winner ? (
            <>
              {winner?.name} <Hash value={record.winner} />
            </>
          ) : (
            "None"
          )}
        </Fact>
        <Fact label="Quotes">{quotes.length}</Fact>
        <Fact label="How it ended">
          {OUTCOMES[decision.outcome]}
          <small><TransactionLink hash={decision.transaction} of="the decision" /></small>
        </Fact>
        <Fact label="Award proof">
          {awardProof ? PROVES[awardProof.proves] : "This outcome needs none"}
          {awardProof && <small><TransactionLink hash={awardProof.transaction} of="the award proof" /></small>}
        </Fact>
        <Fact label="Payment">
          {payment ? "Paid in full to the winner" : "None"}
          {payment && <small><TransactionLink hash={payment.transaction} of="the payment" /></small>}
        </Fact>
        <Fact label="Hash, the same in the file and on Stellar"><Hash value={hash} /></Fact>
      </dl>
      <p className="after-facts">
        <Link to={`/rfqs/${String(rfq)}`}>See RFQ {rfq} on its public page</Link>
      </p>
    </>
  );
}
