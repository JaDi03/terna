import { network, transactionUrl } from "@terna/web/chain.ts";
import type { ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import example from "../../../deployments/testnet/example.json" with { type: "json" };
import { REFUSALS, type Cheat } from "./cheats.ts";
import { Flow } from "./Flow.tsx";
import { flowOf, type FlowNode, type TestResult, type Tried } from "./flow.ts";
import { suppliersWith, type Fact } from "./progress.ts";
import { useTour } from "./useTour.ts";
import { AGAIN, FACTS, testName, TESTS, WORDS } from "./words.ts";

/** A finished purchase, with its transactions as the contract announced them. Public nodes forget events in days. */
const EXAMPLE = example.contract === network.rfqContract ? { ...example, facts: example.facts as Fact[], path: `/rfqs/${String(example.rfq)}`, receiptPath: `/verify?receipt=${String(example.receipt)}`, name: `RFQ ${String(example.rfq)}` } : null;

const clock = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, "0")}`;
};

/** The way back to the app itself, when the server that runs the demo says where it is. */
function Home() {
  const home = import.meta.env.VITE_TERNA_URL;
  return home ? (
    <a className="tour__link" href={home}>
      Go to Terna
    </a>
  ) : null;
}

const ALL_TESTS = Object.keys(TESTS) as Cheat[];

/** What a security test tries and how it ended: green is the contract doing its job. */
function TestLine({ cheat, result }: { cheat: Cheat; result: TestResult | null }) {
  const { trying, passed } = TESTS[cheat];
  const said = {
    passed: `✓ Test passed: ${passed} (${REFUSALS[cheat].name})`,
    failed: `${testName(cheat)} failed: the contract did not block it`,
    unanswered: `${testName(cheat)}: the network gave no answer. The purchase goes on.`,
  };
  return <span className={`test test--${result ?? "running"}`}>{result ? said[result] : `${testName(cheat)}: ${trying} (should be blocked)`}</span>;
}

interface BarProps {
  title: string;
  nodes: FlowNode[] | null;
  /** The purchase in the diagram, when it is not the one under way. */
  of?: string;
  actions: ReactNode;
  children: ReactNode;
  kind?: "start" | "auto" | "over";
}

function Bar({ title, nodes, of, actions, children, kind }: BarProps) {
  return (
    <aside className={`tour${kind ? ` tour--${kind}` : ""}`} aria-label="Guided tour">
      <div className="tour__text">
        {kind === "start" && <p className="tour__label">LIVE TESTNET DEMO</p>}
        <h2>{title}</h2>
        {children}
      </div>
      <div className="tour__actions">{actions}</div>
      {nodes && <Flow nodes={nodes} of={of} />}
    </aside>
  );
}

interface TransactionsProps {
  facts: Fact[];
  suppliers: { id: string; name: string }[];
  tried?: Tried;
  of?: string;
}

function Transactions({ facts, suppliers, tried = {}, of }: TransactionsProps) {
  if (facts.length === 0) return null;
  const passed = ALL_TESTS.filter((cheat) => tried[cheat] === "passed");
  return (
    <details className="tour__details">
      <summary>
        {of && `${of}: `}
        {facts.length === 1 ? "1 transaction on Stellar" : `${String(facts.length)} transactions on Stellar`}
      </summary>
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
      {passed.length > 0 && (
        <>
          <p>Security tests are simulated against the contract, which blocks them, so they have no transaction:</p>
          <ul>
            {passed.map((cheat) => (
              <li key={cheat}>
                {TESTS[cheat].name}: <span className="test--passed">✓ {REFUSALS[cheat].name}</span>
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
  const { run, facts, stand, doing, test, problem, busy, lost, paused, now, left, begin, resume, act, another, showReceipt, receiptShown, leave } = useTour();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  if (!run) {
    const see = busy && EXAMPLE && (
      <button type="button" className="tour__button" onClick={() => void navigate(EXAMPLE.path)}>
        See RFQ {EXAMPLE.rfq}
      </button>
    );
    const go = (
      <button type="button" className={busy && EXAMPLE ? "tour__link" : "tour__button"} disabled={doing !== null} onClick={() => void begin(true)}>
        {doing ? (
          "Starting…"
        ) : busy || problem ? (
          "Try again"
        ) : (
          <>
            <span aria-hidden="true">▶&#xFE0E;</span> Run live demo
          </>
        )}
      </button>
    );
    return (
      <Bar
        title={busy ? "Someone else is running the demo" : "Run a live sealed purchase"}
        kind="start"
        nodes={EXAMPLE && flowOf(EXAMPLE.facts, "done", EXAMPLE.suppliers.length, null)}
        {...(EXAMPLE && { of: EXAMPLE.name })}
        actions={
          <>
            {busy && EXAMPLE ? see : go}
            <span className="tour__links">
              {!busy && (
                <button type="button" className="tour__link" disabled={doing !== null} onClick={() => void begin(false)}>
                  Step by step
                </button>
              )}
              {see && go}
              <Home />
            </span>
          </>
        }
      >
        {busy ? (
          <p>
            The demo lends its test companies to one person at a time, for about five minutes.
            {EXAMPLE && ` Meanwhile, look at RFQ ${String(EXAMPLE.rfq)}, already paid and audited.`}
          </p>
        ) : (
          <p className="tour__plan">
            <strong>5 minutes, no wallet, nothing to connect.</strong>
            <span>A buyer seals an RFQ, two suppliers send encrypted quotes, and the contract blocks 3 cheating attempts live. </span>
            <span>
              The winner is paid in private (0 public USDC) and the auditor signs PASS.
              {EXAMPLE && ` RFQ ${String(EXAMPLE.rfq)}, below, is already finished: inspect it.`}
            </span>
          </p>
        )}
        {EXAMPLE && <Transactions facts={EXAMPLE.facts} suppliers={EXAMPLE.suppliers} of={EXAMPLE.name} />}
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
          <>
            <button type="button" className="tour__button" onClick={() => void leave()}>
              Back to the start
            </button>
            <Home />
          </>
        }
      >
        <p>The demo lends its companies for up to 30 minutes, and takes them back after three with nobody using them. What you did is still on Stellar.</p>
      </Bar>
    );
  }

  const invited = run.companies.filter(({ role }) => role === "supplier").length;
  const nodes = flowOf(facts, stand, invited, run.tried, test?.cheat);
  const passed = ALL_TESTS.filter((cheat) => run.tried[cheat] === "passed").length;
  const status = (what: string, ms: number) => (
    <p className="tour__status" role="status">
      <span>{what}</span> <span aria-hidden="true">{clock(ms)}</span>
    </p>
  );
  if (run.over) {
    const checked = receiptShown && pathname === "/verify" && !doing;
    return (
      <Bar
        title="Your purchase is paid and audited"
        kind="over"
        nodes={nodes}
        actions={
          <>
            {doing ? (
              status(doing.what, now - doing.since)
            ) : checked && !problem ? null : (
              <button type="button" className="tour__button" onClick={() => void showReceipt(EXAMPLE?.receiptPath ?? null)}>
                Check the winner's receipt
              </button>
            )}
            <span className="tour__links">
              <button type="button" className="tour__link" onClick={() => void leave()}>
                Finish the tour
              </button>
              <Home />
            </span>
          </>
        }
      >
        <p>
          {checked
            ? "Below is the page where a bank or an accountant checks the receipt a winner gives them. It proves the amount paid for that RFQ, and nothing else."
            : "Below is what everyone else sees: who took part and who won, with no price. The winner can still prove what it was paid, with a receipt that it downloads and anyone can check."}
        </p>
        <p className={passed === ALL_TESTS.length ? "test--passed" : undefined}>
          {passed === ALL_TESTS.length && "✓ "}
          {passed} of {ALL_TESTS.length} security tests passed{passed === ALL_TESTS.length && ": the contract blocked every attempt to cheat"}.
        </p>
        <Transactions facts={facts} suppliers={run.companies} tried={run.tried} />
        <Problem>{problem}</Problem>
      </Bar>
    );
  }

  const again = stand === "late" || stand === "ended";
  const asks = paused && !again;
  const words = again ? AGAIN[stand] : WORDS[stand === "done" ? "deposits" : stand];
  let main: ReactNode = null;
  if (asks) {
    main = (
      <button type="button" className="tour__button" onClick={resume}>
        Continue the demo
      </button>
    );
  } else if (doing) {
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
      title={asks ? "The demo is paused" : words.title}
      {...(run.auto && !again && !asks && { kind: "auto" as const })}
      nodes={nodes}
      actions={
        <>
          {main}
          <button type="button" className="tour__link" onClick={() => void leave()}>
            {run.auto ? "Stop the demo" : "Leave the tour"}
          </button>
        </>
      }
    >
      {test ? (
        <p role="status">
          <TestLine {...test} />
        </p>
      ) : (
        <p className={stand === "audit" ? "tour__line tour__line--always" : "tour__line"}>
          {asks ? "The page was reloaded, so nothing goes on until you say so. Your purchase is where you left it." : words.line}
          {stand === "create" && !run.auto && " It is already filled in: change the text if you like."}
        </p>
      )}
      <Transactions facts={facts} suppliers={run.companies} tried={run.tried} />
      <Problem>{problem}</Problem>
    </Bar>
  );
}
