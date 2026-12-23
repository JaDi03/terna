import { findStrays, formatUsdc, type AuditorKeys, type RfqView, type Stray } from "@terna/client";
import { useEffect, useState } from "react";
import { auditSigner, network, server } from "../chain.ts";
import { explain } from "../ui/problems.ts";

interface Found extends Stray {
  supplier: string;
  confirmed: boolean;
}

interface Props {
  rfq: RfqView;
  keys: AuditorKeys;
  name: (supplier: string) => string;
}

/** Deposits that reached the contract without a quote, for the auditor to say whose they are. */
export function AuditedStrays({ rfq, keys: { viewKey, identity }, name }: Props) {
  const [found, setFound] = useState<Found[]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  // Once per visit and one supplier at a time: each reads a week of the pool's history
  useEffect(() => {
    let current = true;
    const look = async () => {
      for (const supplier of rfq.invited) {
        const strays = await findStrays(network, rfq.id, supplier);
        if (strays.length === 0) continue;
        const signed = new Set((await server.signedStrays(supplier)).map(({ changeNote }) => changeNote));
        if (!current) return;
        setFound((list) => [
          ...list.filter((stray) => stray.supplier !== supplier),
          ...strays.map((stray) => ({ ...stray, supplier, confirmed: signed.has(stray.changeNote) })),
        ]);
      }
    };
    look().catch((error: unknown) => {
      console.error("stray deposits:", error);
      if (current) setFailed(true);
    });
    return () => {
      current = false;
    };
  }, [rfq]);

  const confirm = async (stray: Found) => {
    if (busy || !identity) return;
    setBusy(true);
    setProblem("");
    try {
      if (!(await auditSigner.confirmStray({ viewKey, identity }, rfq.id, stray.supplier, stray))) {
        setProblem("Stellar no longer shows this deposit. Reload the page to look again.");
        return;
      }
      setFound((list) => list.map((other) => (other.changeNote === stray.changeNote ? { ...other, confirmed: true } : other)));
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setBusy(false);
    }
  };

  if (failed) return <p>Terna could not check whether a deposit arrived without its quote. Reload the page to look again.</p>;
  if (found.length === 0) return null;
  return (
    <section className="form">
      <h3>Deposits without a quote</h3>
      <p>
        These deposits reached the contract, but their quotes did not. Each one names its supplier in the pool. Once you
        confirm it, only that supplier can take it back.
      </p>
      {found.map((stray) => (
        <div key={stray.changeNote.toString()}>
          <p>
            {formatUsdc(stray.amount)} USDC from {name(stray.supplier)}
          </p>
          {stray.confirmed && <p>Confirmed. The supplier can take it back from the page of this RFQ.</p>}
          {!stray.confirmed && !identity && <p>Load your auditor file to confirm it. A view key alone cannot sign.</p>}
          {!stray.confirmed && identity && (
            <button type="button" className="button button--primary" disabled={busy} onClick={() => void confirm(stray)}>
              Confirm it is from {name(stray.supplier)}
            </button>
          )}
        </div>
      ))}
      <p className="problem" role="alert">
        {problem}
      </p>
    </section>
  );
}
