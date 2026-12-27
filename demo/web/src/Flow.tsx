import { transactionUrl } from "@terna/web/chain.ts";
import { REFUSALS } from "./cheats.ts";
import type { FlowNode } from "./flow.ts";

const SAID = { todo: "not yet", working: "in progress", done: "done" };

/** The purchase at a glance. On a phone it is six marks and the name of the current part. */
export function Flow({ nodes }: { nodes: FlowNode[] }) {
  const working = nodes.findIndex(({ state }) => state === "working");
  const done = nodes.filter(({ state }) => state === "done").length;
  const current = nodes[working];
  return (
    <div className="flow">
      <ol className="flow__nodes" aria-label="The purchase, part by part">
        {nodes.map(({ name, state, note, transaction, blocked }) => (
          <li key={name} className={`flow__node flow__node--${state}${blocked ? " flow__node--blocked" : ""}`}>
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
              {blocked && <span className="flow__blocked">Blocked: {REFUSALS[blocked].name}</span>}
            </span>
          </li>
        ))}
      </ol>
      <p className="flow__now" aria-hidden="true">
        <span>{current ? `${String(working + 1)} of ${String(nodes.length)}, ${current.name}` : `${String(done)} of ${String(nodes.length)} done`}</span>
        {current?.blocked && <span className="flow__blocked">Blocked: {REFUSALS[current.blocked].name}</span>}
      </p>
    </div>
  );
}
