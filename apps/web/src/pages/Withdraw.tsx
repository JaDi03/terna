import { companyId, formatUsdc, parseUsdc, type CompanyKeys, type WithdrawRisk, type WithdrawStage } from "@terna/client";
import { useState, useSyncExternalStore, type SyntheticEvent } from "react";
import { transactionUrl, withdrawals, withdrawer } from "../chain.ts";
import type { PoolState } from "../session/pool.ts";
import { Fact } from "../ui/Fact.tsx";
import { explain } from "../ui/problems.ts";
import { Stages } from "../ui/Stages.tsx";

const STAGES: Record<WithdrawStage, string> = {
  proving: "Preparing the withdrawal",
  sending: "Sending to Stellar",
  confirming: "Waiting for Stellar to confirm",
};

const RISKS: Record<WithdrawRisk, string> = {
  "own-account": "This is your deposit address. Anyone can see that the money you deposited there and this money are yours.",
  "same-amount":
    "You received or deposited exactly this amount. The same amount going in and out lets others connect the two. Another amount hides it better.",
};

interface Props {
  keys: CompanyKeys;
  pool: Extract<PoolState, { state: "ready" }>;
  onDone: () => Promise<void>;
}

interface Order {
  amount: bigint;
  recipient: string;
  risks: WithdrawRisk[];
}

/** Takes money out of the private balance, after showing exactly what will be sent and where. */
export function Withdraw({ keys, pool, onDone }: Props) {
  const [amount, setAmount] = useState("");
  const [recipient, setRecipient] = useState("");
  const [order, setOrder] = useState<Order | null>(null);
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState("");
  const company = companyId(keys);
  // One started before the person left this page is still here
  const last = useSyncExternalStore(withdrawals.subscribe, () => withdrawals.of(company));
  const running = last?.stage ? last : null;
  const shown = running ?? order;

  const review = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (checking || running) return;
    withdrawals.clear(company);
    const units = parseUsdc(amount);
    if (units === null || units <= 0n || units > pool.balance) {
      setProblem(`Write an amount up to ${formatUsdc(pool.balance)} USDC.`);
      return;
    }
    setProblem("");
    setChecking(true);
    try {
      const to = recipient.trim();
      setOrder({ amount: units, recipient: to, risks: await withdrawer.review(keys, pool.wallet, to, units) });
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setChecking(false);
    }
  };

  const withdraw = async (asked: Order) => {
    await withdrawals.start(company, asked, async (onStage) => {
      const transaction = await withdrawer.withdraw(keys, pool.wallet, asked.recipient, asked.amount, onStage);
      setAmount("");
      setRecipient("");
      // The money left whatever happens here, so its result does not wait for the new balance
      void onDone().catch(() => undefined);
      return transaction;
    });
    setOrder(null);
  };

  return (
    <>
      <h2>Withdraw</h2>
      {shown ? (
        <div className="form">
          <dl className="facts facts--long">
            <Fact label="Amount">{formatUsdc(shown.amount)} USDC</Fact>
            <Fact label="To">{shown.recipient}</Fact>
          </dl>
          {order?.risks.map((risk) => (
            <p key={risk}>{RISKS[risk]}</p>
          ))}
          <p>It cannot be undone.</p>
          {running?.stage && <Stages labels={STAGES} now={running.stage} />}
          {!running && order && (
            <div className="actions">
              <button type="button" className="button button--primary" onClick={() => void withdraw(order)}>
                Withdraw {formatUsdc(order.amount)} USDC
              </button>
              <button type="button" className="button" onClick={() => { setOrder(null); }}>
                Change it
              </button>
            </div>
          )}
        </div>
      ) : (
        <form className="form" onSubmit={(event) => void review(event)}>
          <p>
            A withdrawal is public: anyone can see the amount and the address, but not that it comes from your company. An
            address nobody connects with you keeps it that way. Only the auditor and Terna's server could connect them.
          </p>
          <fieldset disabled={checking}>
            <label>
              Amount to withdraw, in USDC
              <input
                required
                inputMode="decimal"
                autoComplete="off"
                value={amount}
                onChange={(event) => { setAmount(event.target.value); }}
              />
            </label>
            <label>
              Stellar address
              <input
                required
                autoComplete="off"
                spellCheck={false}
                value={recipient}
                onChange={(event) => { setRecipient(event.target.value); }}
              />
              <small>Do not use an exchange address that asks for a memo: the transfer carries none.</small>
            </label>
            <button type="submit" className="button button--primary">
              {checking ? "Checking the address…" : "Review withdrawal"}
            </button>
          </fieldset>
        </form>
      )}
      <p className="problem" role="alert">
        {problem || (last?.error ? explain(last.error) : "")}
      </p>
      {last && !running && !last.error && (
        <p role="status">
          Withdrawn.{" "}
          {last.transaction && (
            <a href={transactionUrl(last.transaction)} target="_blank" rel="noreferrer">
              View transaction
            </a>
          )}
        </p>
      )}
    </>
  );
}
