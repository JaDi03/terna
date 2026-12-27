import type { Context } from "hono";

/** The body as an object holding exactly these keys, or null. */
export async function fields<K extends string>(c: Context, keys: readonly K[]): Promise<Record<K, unknown> | null> {
  const body: unknown = await c.req.json().catch(() => null);
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const given = Object.keys(body);
  return given.length === keys.length && keys.every((key) => given.includes(key)) ? (body as Record<K, unknown>) : null;
}

export const matches = (value: unknown, pattern: RegExp): value is string => typeof value === "string" && pattern.test(value);
