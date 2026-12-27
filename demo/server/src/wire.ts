/** JSON has no big integers, dates, maps or bytes: each travels as `{ $: kind, v: value }`. */
function tag(value: unknown): unknown {
  if (typeof value === "bigint") return { $: "bigint", v: value.toString() };
  if (value instanceof Date) return { $: "date", v: value.toISOString() };
  if (value instanceof Map) return { $: "map", v: [...(value as Map<unknown, unknown>)].map(tag) };
  if (value instanceof Uint8Array) return { $: "bytes", v: Array.from(value) };
  if (Array.isArray(value)) return value.map(tag);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, tag(field)]));
}

function untag(_key: string, value: unknown): unknown {
  if (typeof value !== "object" || value === null || !("$" in value) || !("v" in value)) return value;
  const { $: kind, v } = value;
  if (kind === "bigint") return BigInt(String(v));
  if (kind === "date") return new Date(String(v));
  if (kind === "map") return new Map(v as [unknown, unknown][]);
  if (kind === "bytes") return Uint8Array.from(v as number[]);
  return value;
}

/** An audit as text, for the tour's page to read back as it was. */
export const encode = (value: unknown): string => JSON.stringify(tag(value));
export const decode = (text: string): unknown => JSON.parse(text, untag) as unknown;
