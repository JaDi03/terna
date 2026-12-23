const DECIMALS = 7;

/** "1000.00" for 1000 USDC; shows more decimals only when the amount has them. */
export function formatUsdc(units: bigint): string {
  const scale = 10n ** BigInt(DECIMALS);
  const whole = (units / scale).toLocaleString("en-US");
  const fraction = (units % scale).toString().padStart(DECIMALS, "0").replace(/0+$/, "");
  return `${whole}.${fraction.padEnd(2, "0")}`;
}

/** Units of an amount a person typed, or null if it is not a plain amount. */
export function parseUsdc(text: string): bigint | null {
  const match = /^(\d{1,12})(?:\.(\d{1,7}))?$/.exec(text.trim());
  if (!match) return null;
  const [, whole = "", fraction = ""] = match;
  return BigInt(whole) * 10n ** BigInt(DECIMALS) + BigInt(fraction.padEnd(DECIMALS, "0"));
}
