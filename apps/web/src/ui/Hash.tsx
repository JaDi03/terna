export function Hash({ value }: { value: string }) {
  return (
    <code className="data" title={value}>
      {value.length > 20 ? `${value.slice(0, 10)}…${value.slice(-8)}` : value}
    </code>
  );
}
