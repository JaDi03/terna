import {
  AwardError,
  awardEnds,
  companyId,
  fitsCeiling,
  formatUsdc,
  lowestBids,
  openBids,
  readCeiling,
  History,
  readDecision,
  rulingEnds,
  type AwardStage,
  type BidView,
  type CompanyKeys,
  type Decision,
  type OpenedBid,
  type RfqView,
} from "@terna/client";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { awarder, network, reader, settler, transactionUrl } from "../chain.ts";
import { usePool } from "../session/pool.ts";
import { Hash } from "../ui/Hash.tsx";
import { namesOf } from "../ui/names.ts";
import { explain } from "../ui/problems.ts";
import { Stages } from "../ui/Stages.tsx";
import { useLoad } from "../ui/useLoad.ts";
import { CancelRfq } from "./CancelRfq.tsx";
import { PaymentReceipt } from "./PaymentReceipt.tsx";
import { Payment } from "./Settlement.tsx";

const STAGES: Record<AwardStage, string> = {
  proving: "Proving the lowest price won, without showing any price",
  sending: "Sending to Stellar",
  confirming: "Waiting for Stellar to confirm",
};
const NONE_FITS: Record<AwardStage, string> = { ...STAGES, proving: "Proving that no quote is within your maximum, without showing any amount" };
const CLOSING: Record<"sending" | "confirming", string> = {
  sending: "Sending to Stellar",
  confirming: "Waiting for Stellar to confirm",
};

interface Props {
  keys: CompanyKeys;
  rfq: RfqView;
  bids: BidView[];
  onDecided: () => void;
}

/** The bids once open: every price for the buyer, its own for a supplier. Shows nothing to anyone else. */
export function Review({ keys, rfq, bids, onDecided }: Props) {
  const company = companyId(keys);
  const isBuyer = rfq.buyer === company;
  const load = useCallback(async () => {
    const readable = isBuyer ? bids : bids.filter(({ supplier }) => supplier === company);
    if (!rfq.drandSignature || (!isBuyer && readable.length === 0)) return null;
    const [approved, names, decision] = await Promise.all([
      reader.approvedSuppliers(),
      // Without the names the companies' IDs are shown
      isBuyer ? reader.supplierNames(rfq.invited).catch(() => new Map<string, string>()) : new Map<string, string>(),
      // Without it the page says less
      readDecision(new History(network), rfq, bids).catch(() => null),
    ]);
    const [opened, ceiling] = await Promise.all([
      openBids(network, rfq, readable, approved, keys.encryptionSeed),
      isBuyer ? readCeiling(network, reader, rfq, keys.encryptionSeed) : null,
    ]);
    return { opened, ceiling, decision, name: namesOf(names) };
  }, [rfq, bids, keys, company, isBuyer]);
  const [review, reload] = useLoad(load);
  const [transaction, setTransaction] = useState<string | null>(null);

  if (isBuyer && rfq.phase === "open") {
    return (
      <>
        <div className="notice">
          <p>
            You are the buyer. The quotes open after {rfq.closesAt.toLocaleString("en-US")}. Then you see the prices here,
            and have until {awardEnds(rfq).toLocaleString("en-US")} to award the RFQ and until{" "}
            {rulingEnds(rfq).toLocaleString("en-US")} to pay the winner.
          </p>
        </div>
        <CancelRfq keys={keys} rfq={rfq} onDone={onDecided} />
      </>
    );
  }
  if (review.state === "failed") {
    return (
      <div className="notice" role="alert">
        <p>The quotes could not be opened on this device. Nothing was decided.</p>
        <button type="button" className="button" onClick={reload}>
          Try again
        </button>
      </div>
    );
  }
  if (review.state === "loading") return rfq.drandSignature ? <p className="pending">Opening the quotes…</p> : null;
  if (!review.value) return null;
  const { opened, ceiling, decision, name } = review.value;
  const own = opened[0];
  if (!isBuyer) return own ? <OwnBid keys={keys} bid={own} bond={bids.find(({ supplier }) => supplier === company)?.bond} decision={decision} rfq={rfq} /> : null;

  const lowest = lowestBids(opened);
  const fits = fitsCeiling(opened, ceiling);
  const rejected = bids.filter(({ supplier, bond }) => bond === "Held" && decision?.invalid.includes(supplier));
  const winning = opened.find(({ supplier }) => supplier === rfq.winner);
  const label = ({ supplier, standing, secret }: OpenedBid) => {
    if (rfq.winner === supplier) return "Winner";
    if (standing === "invalid") return "Invalid";
    if (standing === "removed") return "No longer approved";
    if (ceiling && secret && secret.price > ceiling.amount) return "Over your maximum";
    return lowest.includes(supplier) ? "Lowest price" : "Valid";
  };
  return (
    <>
      <h2>Quotes you received</h2>
      {ceiling && <p>Your maximum budget: <span className="data">{formatUsdc(ceiling.amount)} USDC</span></p>}
      {opened.length === 0 ? (
        <p>No quotes were submitted.</p>
      ) : (
        <ul className="rows">
          {opened.map((bid) => (
            <li key={bid.supplier} className="row row--review">
              <span>
                {name(bid.supplier)} <Hash value={bid.supplier} />
              </span>
              <span className="data">{bid.secret ? `${formatUsdc(bid.secret.price)} USDC` : "Does not open"}</span>
              <span>{label(bid)}</span>
            </li>
          ))}
        </ul>
      )}
      {rejected.length > 0 && (
        <p>
          The auditor found valid what you marked as invalid: {rejected.map(({ supplier }) => name(supplier)).join(", ")}.
          That deposit goes back to its supplier, and the audit of this RFQ says FRAUD DETECTED.
        </p>
      )}
      {rfq.phase === "closed" && (
        <Award
          key={lowest.join()}
          keys={keys}
          rfq={rfq}
          opened={opened}
          lowest={lowest}
          fits={fits}
          name={name}
          onDecided={(sent) => {
            setTransaction(sent);
            onDecided();
          }}
        />
      )}
      {winning?.secret && (
        <Payment
          keys={keys}
          rfq={rfq}
          supplier={winning.supplier}
          price={winning.secret.price}
          name={name(winning.supplier)}
          onPaid={onDecided}
        />
      )}
      {transaction !== null && rfq.phase !== "closed" && (
        <p>
          {rfq.winner ? "Awarded." : rfq.phase === "cancelled" ? "Cancelled." : "Closed without award."}{" "}
          {transaction && (
            <a href={transactionUrl(transaction)} target="_blank" rel="noreferrer">
              View transaction
            </a>
          )}
        </p>
      )}
    </>
  );
}

interface OwnBidProps {
  keys: CompanyKeys;
  bid: OpenedBid;
  bond: BidView["bond"] | undefined;
  /** Null when the network no longer shows how the RFQ was decided. */
  decision: Decision | null;
  rfq: RfqView;
}

function OwnBid({ keys, bid, bond, decision, rfq }: OwnBidProps) {
  const { pool, refresh } = usePool();
  const wallet = pool.state === "ready" ? pool.wallet : null;
  const paid = rfq.phase === "paid" && rfq.winner === bid.supplier;
  // The balance shows the payment even if the buyer's notice of it cannot be read
  useEffect(() => {
    if (!wallet || !paid) return;
    settler
      .collectPayments(keys, wallet, [rfq])
      .then(refresh)
      .catch((error: unknown) => {
        console.error("payment:", error);
      });
  }, [keys, wallet, paid, rfq, refresh]);

  const valid = bid.secret !== null && bid.standing !== "invalid";
  const marked = bond === "Invalid" || bond === "Confirmed" || bond === "Slashed" || decision?.invalid.includes(bid.supplier);
  const lost = decision && !decision.removed.includes(bid.supplier);
  const outcome =
    valid && marked
      ? bond === "Held"
        ? "The buyer left it out by marking it as invalid. The auditor confirmed that the mark was false, so the audit of this RFQ says FRAUD DETECTED."
        : "The buyer left it out by marking it as invalid. If the auditor finds the same as this page, the audit of this RFQ says FRAUD DETECTED."
      : rfq.winner === bid.supplier
      ? paid
        ? "You won this RFQ, and the buyer paid you that amount. It is in your private balance."
        : "You won this RFQ. The contract has no payment from the buyer yet. Money sent to you outside the contract shows in your private balance."
      : rfq.winner
        ? lost
          ? "Another supplier had a lower price, or won a tie."
          : "Another supplier won this RFQ."
        : rfq.phase === "closed"
          ? "The buyer has not awarded the RFQ yet."
          : decision?.outcome === "void" && rfq.hasCeiling && valid
            ? "Every valid quote was above the buyer's sealed maximum budget, so nobody won. The contract checked the proof."
            : "";
  return (
    <>
      <div className="notice">
        <p>
          {valid && bid.secret
            ? `Your quote of ${formatUsdc(bid.secret.price)} USDC opened correctly.`
            : "Your quote did not open correctly, so its deposit goes to the buyer if the auditor confirms it."}{" "}
          {bid.standing === "removed" && rfq.winner !== bid.supplier && "Your company is no longer an approved supplier, so the quote does not count. "}
          {outcome}
        </p>
      </div>
      {paid && <PaymentReceipt keys={keys} rfq={rfq.id} />}
    </>
  );
}

interface AwardProps {
  keys: CompanyKeys;
  rfq: RfqView;
  opened: OpenedBid[];
  lowest: string[];
  /** Whether the lowest price is within the buyer's maximum. */
  fits: boolean;
  name: (id: string) => string;
  /** With the transaction, empty when only its result was found, or null after a failure. */
  onDecided: (transaction: string | null) => void;
}

function Award({ keys, rfq, opened, lowest, fits, name, onDecided }: AwardProps) {
  const { pool } = usePool();
  const [winner, setWinner] = useState(lowest.length === 1 ? (lowest[0] ?? "") : "");
  const [stage, setStage] = useState<AwardStage | null>(null);
  const [problem, setProblem] = useState("");

  const price = opened.find(({ supplier }) => supplier === lowest[0])?.secret?.price;
  const invalid = opened.filter(({ standing }) => standing === "invalid").map(({ supplier }) => name(supplier));

  const decide = async (send: () => Promise<string | null>, first: AwardStage) => {
    if (stage) return;
    setProblem("");
    setStage(first);
    let sent: string | null = null;
    try {
      sent = (await send()) ?? "";
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setStage(null);
      // Also after a failure: the page shows what the contract says now
      onDecided(sent);
    }
  };

  const marks = invalid.length > 0 && (
    <p>
      Marked as invalid: {invalid.join(", ")}. The auditor opens the same quotes: you can collect
      their deposits once it confirms the marks, and a false mark is flagged as fraud.
    </p>
  );

  const ends = awardEnds(rfq);
  let action;
  if (new Date() >= ends) {
    action = (
      <p>
        The 7 days to award this RFQ ended on {ends.toLocaleString("en-US")}. It ends without a winner
        {!fits ? "." : ", and its audit says FRAUD DETECTED because it had a valid quote you could award."}
      </p>
    );
  } else if (price === undefined) {
    // Nothing to prove without a valid quote; if one turns up meanwhile, the person has to look again
    const prove = pool.state === "ready" ? pool.wallet.proveAward : () => Promise.reject(new AwardError("bids-changed"));
    action = (
      <>
        <p>There is no valid quote, so this RFQ can only end without a winner.</p>
        {marks}
        {stage ? (
          <Stages labels={CLOSING} now={stage === "confirming" ? "confirming" : "sending"} />
        ) : (
          <button
            type="button"
            className="button button--primary"
            onClick={() => void decide(() => awarder.closeWithoutAward(keys, rfq.id, prove, setStage), "sending")}
          >
            Close without award
          </button>
        )}
      </>
    );
  } else if (pool.state !== "ready") {
    action =
      pool.state === "opening" ? (
        <p className="pending">Preparing the award…</p>
      ) : (
        <p>
          The award is proven with your private balance open. <Link to="/wallet">See why it is not</Link>
        </p>
      );
  } else if (!fits) {
    const { wallet } = pool;
    action = (
      <>
        <p>
          Every valid quote is above your maximum budget, so this RFQ can only end without a winner. The contract checks a
          proof of it that shows no price. This does not count against you.
        </p>
        {marks}
        {stage ? (
          <Stages labels={NONE_FITS} now={stage} />
        ) : (
          <button
            type="button"
            className="button button--primary"
            onClick={() => void decide(() => awarder.closeWithoutAward(keys, rfq.id, wallet.proveAward, setStage), "proving")}
          >
            Close without award
          </button>
        )}
      </>
    );
  } else {
    const { wallet } = pool;
    action = (
      <>
        {lowest.length > 1 && (
          <fieldset className="choices" disabled={stage !== null}>
            <legend>These suppliers offered the same lowest price. Choose one.</legend>
            {lowest.map((id) => (
              <label key={id} className="choice">
                <input
                  type="radio"
                  name="winner"
                  checked={winner === id}
                  onChange={() => {
                    setWinner(id);
                  }}
                />
                {name(id)}
              </label>
            ))}
          </fieldset>
        )}
        <p>
          You have until {ends.toLocaleString("en-US")} to award it. If you let that time pass with a valid quote, the
          audit of this RFQ says FRAUD DETECTED.
        </p>
        {winner && (
          <p>
            You are awarding <strong>{name(winner)}</strong> at <strong>{formatUsdc(price)} USDC</strong>, the lowest
            valid price. This cannot be changed. No money moves until you pay.
          </p>
        )}
        {marks}
        {stage ? (
          <Stages labels={STAGES} now={stage} />
        ) : (
          <button
            type="button"
            className="button button--primary"
            disabled={!winner}
            onClick={() =>
              void decide(() => awarder.award(keys, rfq.id, winner, wallet.proveAward, setStage), "proving")
            }
          >
            Award RFQ
          </button>
        )}
      </>
    );
  }

  return (
    <section className="form">
      <h2>Award</h2>
      {action}
      <p className="problem" role="alert">
        {problem}
      </p>
      {fits && !stage && new Date() < ends && <CancelRfq keys={keys} rfq={rfq} onDone={() => { onDecided(null); }} />}
    </section>
  );
}
