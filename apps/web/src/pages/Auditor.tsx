import { AuditorKeyError, auditorKeys, auditorKeysFromFile, type AuditorKeyProblem, type AuditorKeys } from "@terna/client";
import { useCallback, useState, type SyntheticEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { network } from "../chain.ts";
import { useAuditor, type AuditorDesk } from "../session/auditor.ts";
import { Older } from "../ui/Older.tsx";
import { PHASES } from "../ui/phase.ts";
import { useLoad } from "../ui/useLoad.ts";
import { AuditedRfq } from "./AuditedRfq.tsx";
import { Collusion } from "./Collusion.tsx";

const PAGE = 20;

const KEY_PROBLEMS: Record<AuditorKeyProblem, string> = {
  unreadable: "That is not an auditor file or a view key. A view key is 0x followed by 64 characters, from 0 to 9 and a to f.",
  "other-pool": "That view key belongs to another pool. Use the one of this contract's auditor.",
  "other-auditor": "That signing key is not the one of this contract's auditor. Nothing was loaded.",
};

export function Auditor() {
  const { desk, setKeys } = useAuditor();
  return (
    <section className="page">
      <h1>Auditor</h1>
      {!desk && (
        <>
          <p className="lead">
            For the independent auditor of this contract. Load your keys and you get your own list of RFQs. For each one that
            closed you see:
          </p>
          <ul className="findings">
            <li>what was bought, every quote with its price, and the buyer's maximum budget</li>
            <li>PASS or FRAUD DETECTED, with the reasons, and the payment the winner received</li>
            <li>the marks that wait for your ruling, and the report to sign and record</li>
          </ul>
        </>
      )}
      {desk ? <Rfqs desk={desk} onClose={() => { setKeys(null); }} /> : <LoadKeys onLoaded={setKeys} />}
    </section>
  );
}

function LoadKeys({ onLoaded }: { onLoaded: (keys: AuditorKeys) => void }) {
  const [problem, setProblem] = useState("");

  const load = async (read: () => Promise<AuditorKeys>) => {
    setProblem("");
    try {
      onLoaded(await read());
    } catch (error) {
      setProblem(KEY_PROBLEMS[error instanceof AuditorKeyError ? error.problem : "unreadable"]);
    }
  };
  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get("key");
    void load(() => auditorKeys(network, typeof value === "string" ? value.trim() : ""));
  };

  return (
    <>
      <div className="form">
        <h2>Load your auditor file</h2>
        <label>
          Auditor file
          <input
            type="file"
            accept=".json,application/json"
            onChange={(event) => {
              const file = event.target.files?.[0];
              // Choosing the same file again must load it again
              event.target.value = "";
              if (file) void load(async () => auditorKeysFromFile(network, await file.text()));
            }}
          />
          <small>
            It holds your view key and your signing key. Both stay in this tab while you move around Terna. Terna never
            receives them, and reloading or closing the tab forgets them.
          </small>
        </label>
      </div>
      <form className="form" onSubmit={submit}>
        <h2>Or read without signing</h2>
        <label>
          View key
          <input name="key" type="password" required autoComplete="off" placeholder="0x…" />
          <small>It reads quotes and payments. It cannot sign a verdict or move funds.</small>
        </label>
        <div className="actions">
          <button type="submit" className="button">
            Open the quotes
          </button>
        </div>
      </form>
      <p className="problem" role="alert">
        {problem}
      </p>
    </>
  );
}

function Rfqs({ desk, onClose }: { desk: AuditorDesk; onClose: () => void }) {
  const [params] = useSearchParams();
  const id = params.get("rfq") ?? "";
  const [shown, setShown] = useState(PAGE);
  const load = useCallback(() => desk.latest(shown), [desk, shown]);
  const [list, reload] = useLoad(load);

  if (/^[1-9]\d{0,14}$/.test(id)) return <AuditedRfq key={id} id={Number(id)} desk={desk} />;
  return (
    <>
      <h2>RFQs to audit</h2>
      {list.state === "loading" && <p className="pending">Reading the contract on Stellar…</p>}
      {list.state === "failed" && (
        <div className="notice" role="alert">
          <p>The Stellar network did not answer.</p>
          <button type="button" className="button" onClick={reload}>
            Try again
          </button>
        </div>
      )}
      {list.state === "ready" && list.value.total === 0 && <p>No RFQ has been created yet.</p>}
      {list.state === "ready" && list.value.total > 0 && (
        <>
          <ul className="rows">
            {list.value.rfqs.map((rfq) => (
              <li key={rfq.id}>
                <Link to={`/auditor?rfq=${String(rfq.id)}`} className="row">
                  <span className="row__title">RFQ {rfq.id}</span>
                  <span>
                    {rfq.bidCount} of {rfq.invited.length} quotes
                  </span>
                  <time dateTime={rfq.closesAt.toISOString()}>{rfq.closesAt.toLocaleString("en-US")}</time>
                  <span className={`phase phase--${rfq.phase}`}>{PHASES[rfq.phase].label}</span>
                </Link>
              </li>
            ))}
          </ul>
          <Older shown={list.value.rfqs.length} total={list.value.total} onMore={() => { setShown((n) => n + PAGE); }} />
        </>
      )}
      <Collusion desk={desk} limit={PAGE} />
      <button type="button" className="button" onClick={onClose}>
        Remove the keys
      </button>
    </>
  );
}
