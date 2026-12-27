import { transactionUrl } from "@terna/web/chain.ts";
import { REFUSALS } from "./cheats.ts";
import type { FlowNode } from "./flow.ts";
import { testName, TESTS } from "./words.ts";

const SAID = { todo: "not yet", working: "in progress", done: "done" };

function Test({ cheat, state }: NonNullable<FlowNode["test"]>) {
  const said = {
    planned: testName(cheat),
    running: `${testName(cheat)} running`,
    passed: `✓ Test ${String(TESTS[cheat].number)}: ${REFUSALS[cheat].name}`,
    failed: `${testName(cheat)} failed`,
    unanswered: `${testName(cheat)}: no answer`,
    skipped: `${testName(cheat)}: not run`,
  };
  return <span className={`flow__test flow__test--${state}`}>{said[state]}</span>;
}

/** The purchase at a glance. On a phone it is six marks and the name of the current part. */
export function Flow({ nodes, of }: { nodes: FlowNode[]; of: string | undefined }) {
  const working = nodes.findIndex(({ state }) => state === "working");
  const done = nodes.filter(({ state }) => state === "done").length;
  const current = nodes[working];
  return (
    <div className="flow">
      <ol className="flow__nodes" aria-label="The purchase, part by part">
        {nodes.map(({ name, state, note, transaction, test }) => (
          <li key={name} className={`flow__node flow__node--${state}`}>
            <span className="flow__text">
              <span className="flow__name">{name}</span>
              <span className="flow__said">, {SAID[state]}: </span>
              {transaction ? (
                <a href={transactionUrl(transaction)} target="_blank" rel="noreferrer">
                  {note}
                </a>
              ) : (
                <span>{note}</span>
              )}
              {test && <Test {...test} />}
            </span>
          </li>
        ))}
      </ol>
      <p className="flow__now" aria-hidden="true">
        <span>{current ? `${String(working + 1)} of ${String(nodes.length)}, ${current.name}` : `${of ? `${of}: ` : ""}${String(done)} of ${String(nodes.length)} done`}</span>
        {current?.test && <Test {...current.test} />}
      </p>
    </div>
  );
}
