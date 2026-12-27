import { network, transactionUrl } from "@terna/web/chain.ts";
import type { ReactNode } from "react";
import { useNavigate } from "react-router";
import example from "../example.json" with { type: "json" };
import { REFUSALS, type Cheat } from "./cheats.ts";
import { Flow } from "./Flow.tsx";
import { flowOf, type FlowNode, type Tried } from "./flow.ts";
import { suppliersWith, type Fact } from "./progress.ts";
import { useTour } from "./useTour.ts";
import { AGAIN, CHEATS, FACTS, WORDS } from "./words.ts";

/** A finished purchase, with its transactions as the contract announced them. Public nodes forget events in days. */
const EXAMPLE = example.contract === network.rfqContract ? { ...example, facts: example.facts as Fact[], path: `/rfqs/${String(example.rfq)}` } : null;

const clock = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, "0")}`;
};

interface BarProps {
  title: string;
  nodes: FlowNode[] | null;
  actions: ReactNode;
  children: ReactNode;
  kind?: "start" | "auto" | "over";
}

function Bar({ title, nodes, actions, children, kind }: BarProps) {
  return (
    <aside className={`tour${kind ? ` tour--${kind}` : ""}`} aria-label="Guided tour">
      <div className="tour__text">
        <h2>{title}</h2>
        {children}
      </div>
      <div className="tour__actions">{actions}</div>
      {nodes && <Flow nodes={nodes} />}
    </aside>
  );
}

interface TransactionsProps {
  facts: Fact[];
  suppliers: { id: string; name: string }[];
  tried?: Tried;
  open?: boolean;
}

function Transactions({ facts, suppliers, tried = {}, open = false }: TransactionsProps) {
  if (facts.length === 0) return null;
  const blocked = (Object.keys(CHEATS) as Cheat[]).filter((cheat) => tried[cheat] === "blocked");
  return (
    <details className="tour__details" open={open}>
      <summary>{facts.length === 1 ? "1 transaction on Stellar" : `${String(facts.length)} transactions on Stellar`}</summary>
      <ul>
        {facts.map(({ kind, supplier, transaction }) => (
          <li key={transaction + kind}>
            <a href={transactionUrl(transaction)} target="_blank" rel="noreferrer">
              {FACTS[kind]}
              {supplier && `, ${suppliers.find(({ id }) => id === supplier)?.name ?? ""}`}
            </a>
          </li>
        ))}
      </ul>
      {blocked.length > 0 && (
        <>
          <p>The contract refused these attempts when they were simulated against it, so they have no transaction:</p>
          <ul>
            {blocked.map((cheat) => (
              <li key={cheat}>
                {CHEATS[cheat].name}: <span className="flow__blocked">{REFUSALS[cheat].name}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </details>
  );
}

const Problem = ({ children }: { children: string }) => (
  <p className="tour__problem" role="alert">
    {children}
  </p>
);

export function Tour() {
  const { run, facts, stand, doing, refused, problem, busy, lost, now, left, begin, act, another, leave } = useTour();
  const navigate = useNavigate();

  if (!run) {
    const see = EXAMPLE && (
      <button type="button" className={busy ? "tour__button" : "tour__link"} onClick={() => void navigate(EXAMPLE.path)}>
        See RFQ {EXAMPLE.rfq}
      </button>
    );
    const go = (
      <button type="button" className={busy && EXAMPLE ? "tour__link" : "tour__button"} disabled={doing !== null} onClick={() => void begin(true)}>
        {doing ? "Starting…" : busy || problem ? "Try again" : "Run live purchase"}
      </button>
    );
    return (
      <Bar
        title={busy ? "Someone else is running a purchase" : EXAMPLE ? `RFQ ${String(EXAMPLE.rfq)}, a real purchase on Stellar Testnet` : "Run a real purchase on Stellar Testnet"}
        kind="start"
        nodes={EXAMPLE && flowOf(EXAMPLE.facts, "done", EXAMPLE.suppliers.length)}
        actions={
          <>
            {busy && EXAMPLE ? see : go}
            <span className="tour__links">
              {!busy && (
                <button type="button" className="tour__link" disabled={doing !== null} onClick={() => void begin(false)}>
                  Step by step
                </button>
              )}
              {busy && EXAMPLE ? go : see}
            </span>
          </>
        }
      >
        <p>
          {busy
            ? `The tour lends its test companies to one person at a time, for about six minutes.${EXAMPLE ? ` Meanwhile, look at RFQ ${String(EXAMPLE.rfq)}, already paid and audited.` : ""}`
            : "One click runs your own: every step in the app below, and three attempts to cheat. It takes about six minutes, with no wallet, passkey or funds."}
        </p>
        {EXAMPLE && <Transactions facts={EXAMPLE.facts} suppliers={EXAMPLE.suppliers} />}
        <Problem>{problem}</Problem>
      </Bar>
    );
  }

  if (lost && !run.over) {
    return (
      <Bar
        title="Your turn is over"
        nodes={null}
        actions={
          <button type="button" className="tour__button" onClick={() => void leave()}>
            Back to the start
          </button>
        }
      >
        <p>The tour lends its companies for up to 30 minutes, and takes them back when its page stays closed for three. What you did is still on Stellar.</p>
      </Bar>
    );
  }

  const invited = run.companies.filter(({ role }) => role === "supplier").length;
  const nodes = flowOf(facts, stand, invited, run.tried);
  // In another tab: the page below is where the purchase goes on
  const see = EXAMPLE && (
    <a className="tour__link" href={EXAMPLE.path} target="_blank" rel="noreferrer">
      See RFQ {EXAMPLE.rfq}
    </a>
  );

  if (run.over) {
    return (
      <Bar
        title="Your purchase is paid and audited"
        kind="over"
        nodes={nodes}
        actions={
          <>
            <button type="button" className="tour__button" onClick={() => void leave()}>
              Finish the tour
            </button>
            {see}
          </>
        }
      >
        <p>Below is what everyone else sees: who took part and who won, with no price.</p>
        <Transactions facts={facts} suppliers={run.companies} tried={run.tried} open />
      </Bar>
    );
  }

  const again = stand === "late" || stand === "ended";
  const words = again ? AGAIN[stand] : WORDS[stand === "done" ? "deposits" : stand];
  const status = (what: string, ms: number) => (
    <p className="tour__status" role="status">
      <span>{what}</span> <span aria-hidden="true">{clock(ms)}</span>
    </p>
  );
  let main: ReactNode = null;
  if (doing) {
    main = status(doing.what, now - doing.since);
  } else if (stand === "wait") {
    const sealed = suppliersWith(facts, "quoted").length === 1 ? "The quote is sealed" : "Both quotes are sealed";
    main = status(left > 0 ? `${sealed}. Deadline in` : "Waiting for the key that opens them", Math.abs(left));
  } else if (run.auto && !problem && !again) {
    main = status("Going on to the next step", 0);
  } else if (words.action) {
    main = (
      <button
        type="button"
        className="tour__button"
        onClick={() => {
          if (again) another();
          else if (stand !== "done") void act(stand);
        }}
      >
        {problem ? "Try again" : words.action}
      </button>
    );
  }
  return (
    <Bar
      title={words.title}
      {...(run.auto && !again && { kind: "auto" as const })}
      nodes={nodes}
      actions={
        <>
          {main}
          <span className="tour__links">
            {see}
            <button type="button" className="tour__link" onClick={() => void leave()}>
              Leave the tour
            </button>
          </span>
        </>
      }
    >
      {refused && CHEATS[refused].step === stand ? (
        <p className="tour__refused">{CHEATS[refused].blocked}</p>
      ) : (
        <p className="tour__line">
          {words.line}
          {stand === "create" && !run.auto && " It is already filled in: change the text if you like."}
        </p>
      )}
      <Transactions facts={facts} suppliers={run.companies} tried={run.tried} />
      <Problem>{problem}</Problem>
    </Bar>
  );
}
