import { formatUsdc, type ReceiptCheck } from "@terna/client";
import { Link } from "react-router";
import { Fact } from "../ui/Fact.tsx";
import { Hash } from "../ui/Hash.tsx";
import { TransactionLink } from "../ui/TransactionLink.tsx";

export interface CheckedReceipt {
  check: Exclude<ReceiptCheck, { state: "other-contract" }>;
  /** The approved name of the supplier, or null when nobody could tell it. */
  supplier: string | null;
  /** The transaction that paid it, or null when the contract's events did not answer. */
  payment: string | null;
}

/** What a payment receipt turned out to be. Nothing of a file that is not authentic is repeated. */
export function ReceiptResult({ result: { check, supplier, payment }, name }: { result: CheckedReceipt; name: string }) {
  if (check.state === "unpaid") {
    return (
      <>
        <p className="verdict verdict--fraud">RFQ {check.rfq} is not paid</p>
        <p className="lead">The contract has no payment for this RFQ, so no receipt of it can be valid. Do not rely on what {name} says.</p>
      </>
    );
  }
  if (check.state === "invalid") {
    return (
      <>
        <p className="verdict verdict--fraud">Receipt not valid</p>
        <p className="lead">
          {name} does not match what is on Stellar{check.rfq !== null && ` for RFQ ${String(check.rfq)}`}. Someone changed
          it, or the winner did not make it. Do not rely on what it says.
        </p>
      </>
    );
  }
  const { rfq } = check;
  return (
    <>
      <p className="verdict verdict--pass">Payment receipt verified</p>
      <p className="lead">
        Issued by the winner of RFQ {rfq}. Proves the exact amount paid for this purchase, verified on Stellar.
      </p>
      <dl className="facts">
        <Fact label="Amount paid">{formatUsdc(check.amount)} USDC</Fact>
        <Fact label="Supplier">
          {supplier} <Hash value={check.supplier} />
        </Fact>
        <Fact label="Payment">
          Paid in full
          <small>
            {payment === null ? "Its transaction could not be looked up now" : <TransactionLink hash={payment} of="the payment" />}
          </small>
        </Fact>
      </dl>
      <p className="after-facts">
        It says nothing about any other payment, or about whether the supplier still has the money.{" "}
        <Link to={`/rfqs/${String(rfq)}`}>See RFQ {rfq} on its public page</Link>
      </p>
    </>
  );
}
