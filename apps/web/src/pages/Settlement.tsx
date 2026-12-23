import {
  canTakeDeposit,
  companyId,
  findStrays,
  formatUsdc,
  rulingEnds,
  type BidView,
  type CompanyKeys,
  type RfqView,
  type SettleStage,
  type SignedStray,
  type Stray,
} from "@terna/client";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { network, server, settler, transactionUrl } from "../chain.ts";
import { usePool, type PoolState } from "../session/pool.ts";
import { explain } from "../ui/problems.ts";
import { ShortBalance } from "../ui/ShortBalance.tsx";
import { Stages } from "../ui/Stages.tsx";

const STAGES: Record<SettleStage, string> = {
  proving: "Preparing the private payment",
  sending: "Sending to Stellar",
  confirming: "Waiting for Stellar to confirm",
};

type Ready = Extract<PoolState, { state: "ready" }>;

interface MoveProps {
  /** What the button says, with the amount. */
  label: string;
  done: string;
  /** What to say when the money was found already moved, without a transaction of this page. */
  found?: string;
  move: (wallet: Ready["wallet"], onStage: (stage: SettleStage) => void) => Promise<string | null>;
  onMoved: () => void;
}

/** One movement of private money: its button, its progress and its result. */
function Move({ label, done, found = done, move, onMoved }: MoveProps) {
  const { pool, refresh } = usePool();
  const [stage, setStage] = useState<SettleStage | null>(null);
  const [problem, setProblem] = useState("");
  const [transaction, setTransaction] = useState<string | null>(null);

  if (transaction !== null) {
    return (
      <p>
        {transaction ? done : found}{" "}
        {transaction && (
          <a href={transactionUrl(transaction)} target="_blank" rel="noreferrer">
            View transaction
          </a>
        )}
      </p>
    );
  }
  if (pool.state === "opening") return <p className="pending">Opening your private balance…</p>;
  if (pool.state !== "ready") {
    return (
      <p>
        Your private balance is not open. <Link to="/balance">See why</Link>
      </p>
    );
  }

  const run = async () => {
    if (stage) return;
    setProblem("");
    setStage("proving");
    try {
      setTransaction((await move(pool.wallet, setStage)) ?? "");
      // The money moved whatever happens here; the balance page can read it again
      await refresh().catch(() => undefined);
    } catch (error) {
      console.error("settlement:", error);
      setProblem(explain(error));
    } finally {
      setStage(null);
      onMoved();
    }
  };
  return (
    <>
      {stage ? (
        <Stages labels={STAGES} now={stage} />
      ) : (
        <button type="button" className="button button--primary" onClick={() => void run()}>
          {label}
        </button>
      )}
      <p className="problem" role="alert">
        {problem}
      </p>
    </>
  );
}

interface PaymentProps {
  keys: CompanyKeys;
  rfq: RfqView;
  supplier: string;
  price: bigint;
  name: string;
  onPaid: () => void;
}

/** Where the buyer pays the winner. */
export function Payment({ keys, rfq, supplier, price, name, onPaid }: PaymentProps) {
  const { pool } = usePool();
  const [started, setStarted] = useState(false);
  if (rfq.phase !== "awarded" && !(started && rfq.phase === "paid")) return null;
  const amount = formatUsdc(price);
  const short = pool.state === "ready" && pool.balance < price && !started;
  return (
    <section className="form">
      <h2>Payment</h2>
      {rfq.phase === "awarded" && (
        <p>
          You are paying <strong>{amount} USDC</strong> to <strong>{name}</strong> from your private balance. The
          contract accepts only this amount to this supplier. It cannot be undone. Pay by{" "}
          {rulingEnds(rfq).toLocaleString("en-US")}: after that, the audit of this RFQ says FRAUD DETECTED.
        </p>
      )}
      {short ? (
        <ShortBalance balance={pool.balance} needed={price} reason="to pay" />
      ) : (
        <Move
          label={`Pay ${amount} USDC`}
          done={`${name} was paid.`}
          found={`${name} is paid. The money left your balance only once.`}
          move={(wallet, onStage) => {
            setStarted(true);
            return settler.pay(keys, wallet, rfq.id, { supplier, price }, onStage);
          }}
          onMoved={onPaid}
        />
      )}
    </section>
  );
}

interface DepositsProps {
  keys: CompanyKeys;
  rfq: RfqView;
  bids: BidView[];
  onTaken: () => void;
}

/** The bid deposits this company can take now, or took while the page was open. */
export function Deposits({ keys, rfq, bids, onTaken }: DepositsProps) {
  const company = companyId(keys);
  const [taken, setTaken] = useState<string[]>([]);
  const own = bids.find(({ supplier }) => supplier === company);
  const open = bids.filter((bid) => taken.includes(bid.supplier) || canTakeDeposit(rfq, bid, company));
  const amount = formatUsdc(rfq.bond);

  const title = own ? "Your security deposit" : "Deposits of invalid quotes";

  if (open.length === 0) {
    let status = "";
    if (own?.bond === "Refunded") status = `Your ${amount} USDC is back in your private balance.`;
    else if (own?.bond === "Invalid") {
      status = `The buyer marked your quote as invalid and the auditor is checking it. You can get your ${amount} USDC back here if the quote was valid, or if there is no answer by ${rulingEnds(rfq).toLocaleString("en-US")}.`;
    } else if (own?.bond === "Confirmed" || own?.bond === "Slashed") {
      status = "The auditor confirmed that your quote was invalid. Its deposit goes to the buyer.";
    } else if (company === rfq.buyer && bids.some(({ bond }) => bond === "Invalid")) {
      status =
        "The auditor is checking the quotes you marked as invalid. You can collect a deposit here once the auditor confirms that its quote was invalid.";
    }
    if (!status) return null;
    return (
      <section className="form">
        <h2>{title}</h2>
        <p>{status}</p>
      </section>
    );
  }
  return (
    <section className="form">
      <h2>{title}</h2>
      {open.map(({ supplier }) => (
        <Move
          key={supplier}
          label={own ? `Get ${amount} USDC back` : `Collect ${amount} USDC`}
          done={`${amount} USDC is in your private balance.`}
          move={(wallet, onStage) => {
            setTaken((list) => [...list, supplier]);
            return settler.takeDeposit(keys, wallet, rfq.id, supplier, onStage);
          }}
          onMoved={onTaken}
        />
      ))}
    </section>
  );
}

/** Deposits of this supplier that reached the contract without its bid. Shows nothing when there are none. */
export function StrayDeposits({ keys, rfq }: { keys: CompanyKeys; rfq: RfqView }) {
  const company = companyId(keys);
  const invited = rfq.invited.includes(company);
  const [strays, setStrays] = useState<(Stray & { signed: SignedStray | null })[]>([]);
  const [failed, setFailed] = useState(false);
  const [serverDown, setServerDown] = useState(false);

  // Once per visit: it reads a week of the pool's history
  useEffect(() => {
    let current = true;
    if (invited) {
      // Without the server a deposit found on chain still shows, as one that waits
      Promise.all([findStrays(network, rfq.id, company), server.signedStrays(company).catch(() => null)])
        .then(([found, signed]) => {
          if (!current) return;
          setServerDown(signed === null);
          setStrays(
            found.map((stray) => ({ ...stray, signed: signed?.find(({ changeNote }) => changeNote === stray.changeNote) ?? null })),
          );
        })
        .catch((error: unknown) => {
          console.error("stray deposits:", error);
          if (current) setFailed(true);
        });
    }
    return () => {
      current = false;
    };
  }, [invited, company, rfq.id]);

  if (failed) {
    return (
      <p>
        Terna could not check whether a deposit of yours reached the contract without its quote. Reload the page to check
        again.
      </p>
    );
  }
  if (strays.length === 0) return null;
  return (
    <section className="form">
      <h2>Deposit without a quote</h2>
      <p>Your deposit reached the contract, but your quote did not go with it. You can get it back once the auditor confirms it is yours.</p>
      {strays.map(({ changeNote, amount, signed }) =>
        signed ? (
          <Move
            key={changeNote.toString()}
            label={`Get ${formatUsdc(amount)} USDC back`}
            done={`${formatUsdc(amount)} USDC is in your private balance.`}
            move={(wallet, onStage) => settler.takeStray(keys, wallet, rfq.id, signed, onStage)}
            onMoved={() => undefined}
          />
        ) : (
          <p key={changeNote.toString()}>
            {formatUsdc(amount)} USDC:{" "}
            {serverDown
              ? "Terna's server did not answer, so this page cannot tell if the auditor confirmed it. Reload it later."
              : "waiting for the auditor. Come back to this page later."}
          </p>
        ),
      )}
    </section>
  );
}
