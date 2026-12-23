/** What is being done now, what is done and what is left. */
export function Stages<S extends string>({ labels, now }: { labels: Record<S, string>; now: S }) {
  const order = Object.keys(labels) as S[];
  return (
    <ol className="stages" aria-live="polite">
      {order.map((name) => {
        const position = order.indexOf(name) - order.indexOf(now);
        return (
          <li key={name} className={position < 0 ? "done" : position === 0 ? "now" : ""}>
            {labels[name]}
          </li>
        );
      })}
    </ol>
  );
}
