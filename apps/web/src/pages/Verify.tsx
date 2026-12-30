import { checkReceipt, checkRecord, parseFile, RECEIPT_FORMAT, rfqHistory, WitnessError, type RecordCheck } from "@terna/client";
import { useCallback, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { network, reader } from "../chain.ts";
import { purchase, recordFile, recordUrl, sampleReceipt, sampleReceiptUrl } from "../ui/example.ts";
import { Fact } from "../ui/Fact.tsx";
import { Hash } from "../ui/Hash.tsx";
import { TransactionLink } from "../ui/TransactionLink.tsx";
import { useLoad } from "../ui/useLoad.ts";
import { ReceiptResult, type CheckedReceipt } from "./ReceiptResult.tsx";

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

const readServed = (url: string): Read => async () => {
  const response = await fetch(url);
  if (!response.ok) throw new Error("the file did not load");
  return new Uint8Array(await response.arrayBuffer());
};

const RECORD = { read: readServed(recordUrl), name: recordFile };
const RECEIPT = { read: readServed(sampleReceiptUrl), name: sampleReceipt };

const readChosen = (file: File): Read => async () =>
  new Uint8Array(file.size > MOST_BYTES ? new ArrayBuffer(0) : await file.arrayBuffer());

/** The receipt its winner just made and wants to see checked, handed over by its own page. */
function readHanded(state: unknown): { read: Read; name: string } | null {
  const { receipt, name } = (state ?? {}) as { receipt?: unknown; name?: unknown };
  if (typeof receipt !== "string" || typeof name !== "string") return null;
  return { read: () => Promise.resolve(new TextEncoder().encode(receipt)), name };
}

/** What the address asks to check: only the files this app serves itself. */
function readAsked(params: URLSearchParams): { read: Read; name: string } | null {
  if (!purchase) return null;
  if (params.get("rfq") === String(purchase.rfq)) return RECORD;
  return params.get("receipt") === String(purchase.receipt) ? RECEIPT : null;
}

/** Checks what the auditor signed, or what a winner says it was paid, against the contract. The file stays in the browser. */
export function Verify() {
  const [params] = useSearchParams();
  const { state } = useLocation() as { state: unknown };
  const [chosen, setChosen] = useState<{ read: Read; name: string; turn: number } | null>(() => {
    const first = readHanded(state) ?? readAsked(params);
    return first && { ...first, turn: 0 };
  });
  const choose = ({ read, name }: { read: Read; name: string }) => {
    setChosen((last) => ({ read, name, turn: (last?.turn ?? 0) + 1 }));
  };

  return (
    <section className="page">
      <h1>Verify an audit record or payment receipt</h1>
      <p className="lead">
        Check whether a purchase audit record or a supplier's payment receipt is authentic and unaltered.
      </p>
      {purchase && (
        <>
          <p id="samples">Try with a sample:</p>
          <div className="actions" role="group" aria-labelledby="samples">
            <button type="button" className="button button--primary" onClick={() => { choose(RECORD); }}>
              Verify the record of RFQ {purchase.rfq}
            </button>
            <button type="button" className="button button--primary" onClick={() => { choose(RECEIPT); }}>
              Verify a sample payment receipt
            </button>
            <a className="button" href={recordUrl} download={recordFile}>
              Download the record
            </a>
            <a className="button" href={sampleReceiptUrl} download={sampleReceipt}>
              Download the receipt
            </a>
          </div>
        </>
      )}
      <div className="form">
        <label>
          Choose a file to verify
          <input
            type="file"
            accept=".json,application/json"
            onChange={(event) => {
              const file = event.target.files?.[0];
              // Choosing the same file again must check it again
              event.target.value = "";
              if (file) choose({ read: readChosen(file), name: file.name });
            }}
          />
          <small>
            Check an audit record or payment receipt (.json) from a supplier or auditor. Checked locally in your browser.
            {purchase && " No file? Use the sample buttons above, or download one, change a digit and choose it here to see it fail."}
          </small>
        </label>
      </div>
      <div aria-live="polite">{chosen && <Checked key={chosen.turn} read={chosen.read} name={chosen.name} />}</div>
    </section>
  );
}

type Checking = { receipt: CheckedReceipt } | { record: RecordCheck };

async function check(file: Uint8Array<ArrayBuffer>): Promise<Checking> {
  if (parseFile(file)?.format !== RECEIPT_FORMAT) return { record: await checkRecord(network, reader, file) };
  const receipt = await checkReceipt(network, reader, file);
  if (receipt.state === "other-contract") return { record: receipt };
  if (receipt.state !== "authentic") return { receipt: { check: receipt, supplier: null, payment: null } };
  // The receipt is already checked: without these two the page only says less
  const [supplier, history] = await Promise.all([
    reader.supplierName(receipt.supplier).catch(() => null),
    rfqHistory(network, receipt.rfq).catch(() => null),
  ]);
  const payment = history?.steps.find(({ kind }) => kind === "paid")?.transaction ?? null;
  return { receipt: { check: receipt, supplier, payment } };
}

function Checked({ read, name }: { read: Read; name: string }) {
  const load = useCallback(async (): Promise<Checking | "disagree"> => {
    try {
      return await check(await read());
    } catch (error) {
      if (error instanceof WitnessError) return "disagree";
      throw error;
    }
  }, [read]);
  const [checked, reload] = useLoad(load);

  if (checked.state === "loading") return <p className="pending">Verifying {name}…</p>;
  if (checked.state === "failed" || checked.value === "disagree") {
    return (
      <div className="notice" role="alert">
        <p>
          {checked.state === "failed"
            ? "The file could not be checked, because it could not be read or Stellar did not answer."
            : "Two Stellar nodes have to say the same, and they did not. This says nothing about the file."}
        </p>
        <button type="button" className="button" onClick={reload}>
          Check it again
        </button>
      </div>
    );
  }
  const { value } = checked;
  return "receipt" in value ? <ReceiptResult result={value.receipt} name={name} /> : <Result check={value.record} name={name} />;
}

export function Result({ check, name }: { check: RecordCheck; name: string }) {
  if (check.state === "not-a-record") {
    return (
      <>
        <h2>Not a record or a receipt</h2>
        <p className="lead">{name} is not a file that Terna's auditor signs or that a winner makes, or it is damaged.</p>
      </>
    );
  }
  if (check.state === "other-contract") {
    return (
      <>
        <h2>File of another contract</h2>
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
