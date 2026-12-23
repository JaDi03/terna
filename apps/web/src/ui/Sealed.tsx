/** A value that exists on chain but that the public cannot read. */
export function Sealed({ label }: { label: string }) {
  return <span className="sealed">{label}</span>;
}
