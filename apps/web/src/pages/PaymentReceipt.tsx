import { makeReceipt, receiptFile, type CompanyKeys, type ReceiptStage } from "@terna/client";
import { useState } from "react";
import { Link } from "react-router";
import { network, reader } from "../chain.ts";
import { usePool, type PoolState } from "../session/pool.ts";
import { explain } from "../ui/problems.ts";
import { save } from "../ui/save.ts";
import { Stages } from "../ui/Stages.tsx";

const STAGES: Record<ReceiptStage, string> = {
  proving: "Preparing your receipt…",
  checking: "Confirming receipt before download…",
};

interface Props {
  keys: CompanyKeys;
  rfq: number;
}

/** What the winner gives to whoever has to know how much it was paid, and what that shows. */
export function PaymentReceipt({ keys, rfq }: Props) {
  const { pool } = usePool();
  const [stage, setStage] = useState<ReceiptStage | null>(null);
  const [problem, setProblem] = useState("");
  const [receipt, setReceipt] = useState<string | null>(null);

  const download = async ({ wallet }: Extract<PoolState, { state: "ready" }>) => {
    if (stage) return;
    setProblem("");
    setStage("proving");
    try {
      const made = receipt ?? (await makeReceipt(network, reader, keys, rfq, wallet.proveAward, setStage));
      setReceipt(made);
      save(receiptFile(rfq), made, "application/json");
    } catch (error) {
      console.error("receipt:", error);
      setProblem(explain(error));
    } finally {
      setStage(null);
    }
  };

  let action;
  if (stage) {
    action = <Stages labels={STAGES} now={stage} />;
  } else if (pool.state === "ready") {
    action = (
      <button type="button" className="button" onClick={() => void download(pool)}>
        Download payment receipt
      </button>
    );
  } else if (pool.state === "opening") {
    action = <p className="pending">Opening your private balance…</p>;
  } else {
    action = (
      <p>
        Your private balance is not open, so the receipt cannot be made yet. <Link to="/wallet">Go to Wallet</Link>
      </p>
    );
  }

  return (
    <>
      <h2>Payment receipt</h2>
      <p>
        With this file a bank, an accountant or an auditor can check what you were paid for this RFQ. It shows the exact
        amount, which is also what the buyer paid. It does not show your balance or your other payments. Whoever has the
        file can pass it on, and you cannot take it back. If you withdraw this same amount, they could find that
        withdrawal on Stellar.
      </p>
      {action}
      <p className="problem" role="alert">
        {problem}
      </p>
      {receipt !== null && !stage && (
        <p role="status">
          Receipt downloaded.{" "}
          <Link to="/verify" state={{ receipt, name: receiptFile(rfq) }}>
            Preview how a bank or auditor sees it
          </Link>
        </p>
      )}
    </>
  );
}
