import type { CallStage, CompanyKeys, RfqView } from "@terna/client";
import { useState } from "react";
import { awarder } from "../chain.ts";
import { explain } from "../ui/problems.ts";
import { Stages } from "../ui/Stages.tsx";

const STAGES: Record<CallStage, string> = {
  sending: "Sending to Stellar",
  confirming: "Waiting for Stellar to confirm",
};

interface Props {
  keys: CompanyKeys;
  rfq: RfqView;
  onDone: () => void;
}

/** Ends the RFQ before an award. It cannot be undone, so it takes a second click. */
export function CancelRfq({ keys, rfq, onDone }: Props) {
  const [asking, setAsking] = useState(false);
  const [stage, setStage] = useState<CallStage | null>(null);
  const [problem, setProblem] = useState("");
  const sealed = rfq.phase === "open";

  const cancel = async () => {
    setProblem("");
    setStage("sending");
    try {
      await awarder.cancel(keys, rfq, setStage);
      onDone();
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setStage(null);
      setAsking(false);
    }
  };

  let action;
  if (stage) action = <Stages labels={STAGES} now={stage} />;
  else if (!asking) {
    action = (
      <button type="button" className="button" onClick={() => { setAsking(true); }}>
        Cancel this RFQ
      </button>
    );
  } else {
    action = (
      <>
        <p>
          {sealed
            ? "Nobody has read a quote yet, so cancelling now does not count against you. Suppliers get their deposits back. It cannot be undone."
            : "You have already seen the prices. If you cancel now, that stays public and the audit of this RFQ says FRAUD DETECTED. Suppliers get their deposits back. It cannot be undone."}
        </p>
        <div className="actions">
          <button type="button" className="button button--primary" onClick={() => void cancel()}>
            {sealed ? "Cancel RFQ for good" : "Cancel anyway"}
          </button>
          <button type="button" className="button" onClick={() => { setAsking(false); }}>
            Keep RFQ
          </button>
        </div>
      </>
    );
  }
  return (
    <div className="form">
      {action}
      <p className="problem" role="alert">
        {problem}
      </p>
    </div>
  );
}
