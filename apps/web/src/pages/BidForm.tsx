import { companyId, formatUsdc, parseUsdc, type BidStage, type CompanyKeys, type RfqView } from "@terna/client";
import { useState, type SyntheticEvent } from "react";
import { Link } from "react-router";
import { bidder, network, transactionUrl } from "../chain.ts";
import { usePool } from "../session/pool.ts";
import { Fact } from "../ui/Fact.tsx";
import { explain } from "../ui/problems.ts";
import { ShortBalance } from "../ui/ShortBalance.tsx";
import { Stages } from "../ui/Stages.tsx";
import { useDraft } from "../ui/useDraft.ts";

const STAGES: Record<BidStage, string> = {
  sealing: "Sealing your price until the deadline",
  proving: "Proving your deposit without showing your balance",
  sending: "Sending to Stellar",
  confirming: "Waiting for Stellar to confirm",
};

interface Props {
  keys: CompanyKeys;
  rfq: RfqView;
  bidders: string[];
  /** Whether the company has what is being bought on screen. */
  readable: boolean;
  onBid: () => void;
}

/** Where an invited supplier bids. Shows nothing to anyone else. */
export function BidForm({ keys, rfq, bidders, readable, onBid }: Props) {
  const { pool, refresh } = usePool();
  const [price, setPrice] = useState<bigint | null>(null);
  const [stage, setStage] = useState<BidStage | null>(null);
  const [problem, setProblem] = useState("");
  const [transaction, setTransaction] = useState<string | null>(null);

  const supplier = companyId(keys);
  const { draft, save, drop } = useDraft(`${supplier}/quote/${String(rfq.id)}`);
  const deposit = formatUsdc(rfq.bond);
  if (!rfq.invited.includes(supplier)) return null;
  // Once the bids are open, the result takes the place of this
  if (rfq.drandSignature && !stage && !problem) return null;
  if (transaction !== null || bidders.includes(supplier)) {
    // Cancelled before the deadline: what is left to do is taking the deposit back
    if (rfq.phase !== "open" && rfq.phase !== "opening") return null;
    return (
      <div className="notice">
        <p>
          Your quote is in. Its price stays sealed until the deadline, and it cannot be changed. The contract holds your
          security deposit of {deposit} USDC. You can get it back on this page once the RFQ is decided, if your quote
          opens correctly.
          {transaction && (
            <>
              {" "}
              <a href={transactionUrl(transaction)} target="_blank" rel="noreferrer">
                View transaction
              </a>
            </>
          )}
        </p>
      </div>
    );
  }
  if (rfq.phase !== "open" && !stage) {
    if (!problem) return null;
    return (
      <section className="form">
        <h2>Your quote</h2>
        <p className="problem" role="alert">
          {problem}
        </p>
      </section>
    );
  }
  if (!readable && !stage) {
    return (
      <section className="form">
        <h2>Your quote</h2>
        <p>You can send a quote once you can read the RFQ details on this page.</p>
      </section>
    );
  }

  const { minAmount, maxAmount } = network;

  const review = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get("price");
    const amount = typeof value === "string" ? parseUsdc(value.trim()) : null;
    if (amount === null || amount < minAmount || amount > maxAmount) {
      setProblem(`The price must be between ${formatUsdc(minAmount)} and ${formatUsdc(maxAmount)} USDC.`);
      return;
    }
    setProblem("");
    setPrice(amount);
  };

  const submit = async () => {
    if (price === null || stage || pool.state !== "ready") return;
    setProblem("");
    setStage("sealing");
    try {
      setTransaction((await bidder.submit(keys, pool.wallet, rfq, price, setStage)) ?? "");
      drop();
      onBid();
      // The bid is in whatever happens here; the wallet can read it again
      await refresh().catch(() => undefined);
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setStage(null);
    }
  };

  let step;
  if (pool.state === "ready" && pool.balance < rfq.bond) {
    step = <ShortBalance balance={pool.balance} needed={rfq.bond} reason="for the security deposit" />;
  } else if (pool.state !== "ready") {
    step =
      pool.state === "opening" ? (
        <p className="pending">Opening your private balance…</p>
      ) : (
        <p>
          Your private balance is not open. <Link to="/wallet">See why</Link>
        </p>
      );
  } else if (!draft) {
    step = null;
  } else if (price === null) {
    step = (
      <form
        onSubmit={review}
        onChange={(event) => {
          save(event.currentTarget);
        }}
      >
        <fieldset>
          <label>
            Price you charge for the whole order, in USDC
            <input name="price" required inputMode="decimal" autoComplete="off" defaultValue={draft.price?.[0]} />
            <small>
              The buyer pays you this if you win. The lowest price wins. Nobody can read it before the deadline.
              {rfq.hasCeiling && " This buyer set a maximum budget, sealed like your price: a quote above it cannot win."}
            </small>
          </label>
          <dl className="facts">
            <Fact label="Security deposit, set by the buyer">
              {deposit} USDC
              <small>It leaves your private balance when you submit. You get it back once the RFQ is decided.</small>
            </Fact>
          </dl>
          <button type="submit" className="button button--primary">
            Review quote
          </button>
        </fieldset>
      </form>
    );
  } else {
    step = (
      <>
        <dl className="facts">
          <Fact label="You charge">
            {formatUsdc(price)} USDC
            <small>The buyer pays you this if you win.</small>
          </Fact>
          <Fact label="Security deposit you pay now">
            {deposit} USDC
            <small>You get it back once the RFQ is decided, if your quote opens correctly.</small>
          </Fact>
        </dl>
        <p>Your quote is final. You can send one, and you cannot change it later.</p>
        {stage ? (
          <Stages labels={STAGES} now={stage} />
        ) : (
          <div className="actions">
            <button type="button" className="button button--primary" onClick={() => void submit()}>
              Submit quote
            </button>
            <button
              type="button"
              className="button"
              onClick={() => {
                setPrice(null);
                setProblem("");
              }}
            >
              Change price
            </button>
          </div>
        )}
      </>
    );
  }

  return (
    <section className="form">
      <h2>Your quote</h2>
      {step}
      <p className="problem" role="alert">
        {problem}
      </p>
    </section>
  );
}
