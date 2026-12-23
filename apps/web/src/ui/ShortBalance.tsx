import { formatUsdc } from "@terna/client";
import { Link } from "react-router";

/** Shown where the private balance does not cover what comes next. */
export function ShortBalance({ balance, needed, reason }: { balance: bigint; needed: bigint; reason: string }) {
  return (
    <>
      <p>
        You need {formatUsdc(needed)} USDC in your private balance {reason}. It has {formatUsdc(balance)} USDC.
      </p>
      <p>
        Deposits are public. Adding exactly this amount and using it right away lets others connect it with your company.
        Add a larger, round amount and, if the deadline allows, wait before you use it.
      </p>
      <p>
        <Link to="/balance">Add funds</Link>
      </p>
    </>
  );
}
