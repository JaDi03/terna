import { ServerError, readRecoveryKey } from "@terna/client";
import { network, reader, transactionUrl } from "@terna/web/chain.ts";
import { usePool } from "@terna/web/session/pool.ts";
import { markRecoverySaved } from "@terna/web/session/recovery.ts";
import { useSession } from "@terna/web/session/session.ts";
import { explain } from "@terna/web/ui/problems.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import example from "../example.json" with { type: "json" };
import { buyerOf, findRfq, introduce, perform, signIn, suppliersOf, type Hands } from "./actions.ts";
import { borrow, giveBack, renew } from "./api.ts";
import { useDemoAuditor } from "./demo-auditor.ts";
import { PageProblem, pause, Stuck } from "./drive.ts";
import { readFacts, standOf, STEPS, suppliersWith, type Fact, type Stand, type Step } from "./progress.ts";
import { savedRun, saveRun, type Run } from "./run.ts";

const RENEW_MS = 45_000;
const LOOK_MS = 5000;
/** After a step, how long the contract may take to announce it. */
const CONFIRM_LOOKS = 20;
const CONFIRM_MS = 1500;

interface Words {
  title: string;
  line: string;
  action: string | null;
}

const WORDS: Record<Step, Words> = {
  create: {
    title: "Create a sealed RFQ",
    line: "You are the buyer. You need 3 rack PDUs and will pay 5 USDC at most. Suppliers learn that there is a maximum, never how much.",
    action: "Create the RFQ",
  },
  quote: {
    title: "Send two sealed quotes",
    line: "Now you are the suppliers. One asks 3 USDC, the other 3.50. Nobody can read a price before the deadline, not even the buyer.",
    action: "Send both quotes",
  },
  wait: {
    title: "Wait for the deadline",
    line: "The prices are locked until then. drand, a public network, publishes the key that opens them about 30 seconds later.",
    action: null,
  },
  award: {
    title: "Award the lowest price",
    line: "You are the buyer again, and both prices are open. The contract only accepts a winner with proof that its price is the lowest.",
    action: "Award the RFQ",
  },
  pay: {
    title: "Pay the winner",
    line: "The contract accepts one payment: this exact price, to this supplier. Nobody else sees the amount.",
    action: "Pay the winner",
  },
  audit: {
    title: "Audit the purchase",
    line: "Now you are the auditor. You open every quote again, compare it with what the buyer did, and sign the verdict. In this tour the demo's server holds the auditor's keys.",
    action: "Audit and sign",
  },
  deposits: {
    title: "Return the deposits",
    line: "Each supplier left 1 USDC that it loses if its quote does not open. Both opened, so both suppliers get it back.",
    action: "Return both deposits",
  },
};

const AGAIN: Record<"late" | "ended", Words> = {
  late: {
    title: "The deadline is too close",
    line: "There is no time left to seal and send a quote for this RFQ. Create another one to go on.",
    action: "Create another RFQ",
  },
  ended: {
    title: "This RFQ has no winner",
    line: "It was cancelled or closed without an award. Create another one to go on.",
    action: "Create another RFQ",
  },
};

const FACTS: Record<Fact["kind"], string> = {
  created: "RFQ created",
  quoted: "Sealed quote",
  opened: "Quotes opened",
  awarded: "RFQ awarded",
  paid: "Winner paid",
  signed: "Verdict signed",
  refunded: "Deposit returned",
  void: "Closed without a winner",
  cancelled: "RFQ cancelled",
};

const clock = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, "0")}`;
};

function problemOf(error: unknown): string {
  if (error instanceof PageProblem) return "The page below says what happened. Nothing is repeated: the tour checks the contract first.";
  if (error instanceof Stuck) return "This took longer than it should. Try again: the tour checks the contract first and repeats nothing.";
  return error instanceof ServerError ? explain(error) : "This did not finish. Try again: the tour checks the contract first and repeats nothing.";
}

export function Tour() {
  const { session, start, end } = useSession();
  const { pool } = usePool();
  const audit = useDemoAuditor();
  const navigate = useNavigate();
  const [run, setRun] = useState<Run | null>(savedRun);
  const [facts, setFacts] = useState<Fact[]>([]);
  const [doing, setDoing] = useState<{ stand: Stand; what: string; since: number } | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [lost, setLost] = useState(false);
  const [now, setNow] = useState(Date.now);

  const live = useRef({ session, pool });
  useEffect(() => {
    live.current = { session, pool };
  });
  const hands = useMemo<Hands>(
    () => ({
      session: () => live.current.session,
      pool: () => live.current.pool,
      start,
      signOut: end,
      audit,
      go: (path) => void navigate(path),
      say: (what) => {
        setDoing((last) => last && { ...last, what });
      },
    }),
    [start, end, audit, navigate],
  );

  const update = useCallback((next: Run | null) => {
    saveRun(next);
    setRun(next);
  }, []);

  const look = useCallback(async ({ rfq, since, companies }: Run): Promise<Fact[]> => {
    if (!rfq) return [];
    const found = await readFacts(network, rfq.id, suppliersOf({ companies }).map(({ id }) => id), new Date(since));
    // A node a little behind does not take back what another one already said
    setFacts((last) => (found.length >= last.length ? found : last));
    return found;
  }, []);

  const suppliers = run ? suppliersOf(run).map(({ id }) => id) : [];
  const stand = doing?.stand ?? standOf(run?.rfq ?? null, facts, suppliers, now);
  const working = doing !== null;

  useEffect(() => {
    if (!run) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [run]);

  // Its own buttons are not the only way: the person may use the ones on the page
  useEffect(() => {
    if (!run?.rfq) return;
    const read = () => void look(run).catch(() => undefined);
    read();
    if (run.over) return;
    const timer = setInterval(read, LOOK_MS);
    return () => {
      clearInterval(timer);
    };
  }, [run, look]);

  const token = run && !run.over ? run.token : null;
  useEffect(() => {
    if (token === null) return;
    const keep = () =>
      void renew(token).then(
        (kept) => {
          if (!kept) setLost(true);
        },
        () => undefined,
      );
    keep();
    const timer = setInterval(keep, RENEW_MS);
    return () => {
      clearInterval(timer);
    };
  }, [token]);

  // The end: the public page, with nobody signed in, and the companies free for the next person
  useEffect(() => {
    if (stand !== "done" || working || !run?.rfq || run.over) return;
    end();
    audit(null);
    void navigate(`/rfqs/${String(run.rfq.id)}`);
    scrollTo(0, 0);
    void giveBack(run.token).catch(() => undefined);
    update({ ...run, over: true });
  }, [stand, working, run, end, audit, navigate, update]);

  const begin = async () => {
    setDoing({ stand: "create", what: "Preparing your companies", since: Date.now() });
    setProblem("");
    setBusy(false);
    setLost(false);
    setFacts([]);
    try {
      const loan = await borrow();
      if (!loan) {
        update(null);
        setBusy(true);
        return;
      }
      const next: Run = { ...loan, since: Date.now() - 60_000, before: null, rfq: null, over: false };
      for (const { id } of loan.companies) markRecoverySaved(id);
      update(next);
      await introduce(suppliersOf(next));
      const buyer = buyerOf(next);
      await start(await readRecoveryKey(buyer.recoveryKey), buyer.name);
      void navigate("/rfqs/new");
      scrollTo(0, 0);
    } catch (error) {
      setProblem(problemOf(error));
    } finally {
      setDoing(null);
    }
  };

  const act = async (step: Exclude<Step, "wait">) => {
    if (!run || doing) return;
    setProblem("");
    setDoing({ stand: step, what: "Checking the contract", since: Date.now() });
    let current = run;
    try {
      if (step === "create") {
        const made = await findRfq(current);
        if (made) {
          update({ ...current, rfq: made });
          return;
        }
        if (current.before === null) {
          current = { ...current, before: await reader.count() };
          update(current);
        }
        await signIn(hands, buyerOf(current));
      }
      const before = await look(current);
      if (step !== "create" && standOf(current.rfq, before, suppliers, Date.now()) !== step) return;
      await perform(step, hands, current, before);
      hands.say("Reading the result from the contract");
      for (let i = 0; i < CONFIRM_LOOKS; i++) {
        if (step === "create") {
          const rfq = await findRfq(current);
          if (rfq) {
            update({ ...current, rfq });
            await look({ ...current, rfq });
            return;
          }
        } else if (standOf(current.rfq, await look(current), suppliers, Date.now()) !== step) return;
        await pause(CONFIRM_MS);
      }
      throw new Stuck();
    } catch (error) {
      console.error("tour:", error);
      setProblem(problemOf(error));
    } finally {
      setDoing(null);
    }
  };

  const another = () => {
    if (!run) return;
    setFacts([]);
    setProblem("");
    update({ ...run, before: null, rfq: null });
    void signIn(hands, buyerOf(run)).then(() => navigate("/rfqs/new"));
  };

  const leave = () => {
    if (run && !run.over) void giveBack(run.token).catch(() => undefined);
    end();
    audit(null);
    update(null);
    setFacts([]);
    setProblem("");
    setLost(false);
    void navigate("/");
  };

  const nameOf = (id: string) => run?.companies.find((company) => company.id === id)?.name ?? "";
  const ledger = facts.map(({ kind, supplier, transaction }) => (
    <li key={transaction + kind}>
      <a href={transactionUrl(transaction)} target="_blank" rel="noreferrer">
        {FACTS[kind]}
        {supplier && `, ${nameOf(supplier)}`}
      </a>
    </li>
  ));

  if (!run) {
    const hasExample = example.contract === network.rfqContract;
    return (
      <aside className="tour" aria-label="Guided tour">
        <div className="tour__text">
          <h2>{busy ? "Someone else is on the tour" : "Run a real sealed purchase"}</h2>
          <p>
            {busy
              ? `The tour lends its companies to one person at a time, for about six minutes. ${hasExample ? `Meanwhile, look at RFQ ${String(example.rfq)}, a real purchase that is already paid and audited.` : "Try again in a few minutes."}`
              : "You play the buyer, two suppliers and the auditor on Stellar Testnet. It takes about six minutes, and you need no wallet, passkey or funds."}
          </p>
          <p className="tour__problem" role="alert">
            {problem}
          </p>
        </div>
        <div className="tour__actions">
          {busy && hasExample && (
            <button type="button" className="tour__button" onClick={() => void navigate(`/rfqs/${String(example.rfq)}`)}>
              See RFQ {example.rfq}
            </button>
          )}
          <button type="button" className={busy && hasExample ? "tour__link" : "tour__button"} disabled={working} onClick={() => void begin()}>
            {working ? "Starting…" : busy || problem ? "Try again" : "Start the tour"}
          </button>
        </div>
      </aside>
    );
  }

  if (lost && !run.over) {
    return (
      <aside className="tour" aria-label="Guided tour">
        <div className="tour__text">
          <h2>Your turn is over</h2>
          <p>The tour lends its companies for up to 30 minutes, and takes them back when its page stays closed for three. What you did is still on Stellar.</p>
        </div>
        <div className="tour__actions">
          <button type="button" className="tour__button" onClick={leave}>
            Back to the start
          </button>
        </div>
      </aside>
    );
  }

  if (run.over) {
    return (
      <aside className="tour" aria-label="Guided tour">
        <div className="tour__text">
          <h2>Your purchase is paid and audited</h2>
          <p>Below is what everyone else sees: who took part and who won, with no price. These are your {facts.length} transactions on Stellar.</p>
          <ul className="tour__ledger">{ledger}</ul>
        </div>
        <div className="tour__actions">
          <button type="button" className="tour__button" onClick={leave}>
            Finish the tour
          </button>
        </div>
      </aside>
    );
  }

  const words = stand === "late" || stand === "ended" ? AGAIN[stand] : WORDS[stand === "done" ? "deposits" : stand];
  const position = STEPS.indexOf(stand as Step) + 1;
  const left = (run.rfq?.closesAt ?? 0) - now;
  const quotes = suppliersWith(facts, "quoted").length;
  return (
    <aside className="tour" aria-label="Guided tour">
      <div className="tour__text">
        {position > 0 && (
          <p className="tour__step">
            Step {position} of {STEPS.length}
          </p>
        )}
        <h2>{words.title}</h2>
        <p>{words.line}</p>
        {ledger.length > 0 && (
          <details>
            <summary>{ledger.length === 1 ? "1 transaction on Stellar" : `${String(ledger.length)} transactions on Stellar`}</summary>
            <ul className="tour__ledger">{ledger}</ul>
          </details>
        )}
        <p className="tour__problem" role="alert">
          {problem}
        </p>
      </div>
      <div className="tour__actions">
        {doing ? (
          <p className="tour__status" role="status">
            <span>{doing.what}</span> <span aria-hidden="true">{clock(now - doing.since)}</span>
          </p>
        ) : stand === "wait" ? (
          <p className="tour__status" role="status">
            <span>{left > 0 ? `${quotes === 1 ? "The quote is" : "Both quotes are"} sealed. Deadline in` : "Waiting for the key that opens them"}</span>{" "}
            <span aria-hidden="true">{clock(Math.abs(left))}</span>
          </p>
        ) : stand === "late" || stand === "ended" ? (
          <button type="button" className="tour__button" onClick={another}>
            {words.action}
          </button>
        ) : (
          words.action && (
            <button type="button" className="tour__button" onClick={() => void act(stand as Exclude<Step, "wait">)}>
              {problem ? "Try again" : words.action}
            </button>
          )
        )}
        {!doing && (
          <button type="button" className="tour__link" onClick={leave}>
            Leave the tour
          </button>
        )}
      </div>
    </aside>
  );
}
