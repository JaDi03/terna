import { companyId, formatUsdc, parseUsdc, type CompanyKeys, type WithdrawRisk, type WithdrawStage } from "@terna/client";
import { useEffect, useEffectEvent, useState, useSyncExternalStore, type SyntheticEvent } from "react";
import { transactionUrl, withdrawals, withdrawer } from "../chain.ts";
import type { PoolState } from "../session/pool.ts";
import type { WithdrawSource } from "../session/withdrawals.ts";
import { Fact } from "../ui/Fact.tsx";
import { explain } from "../ui/problems.ts";
import { Stages } from "../ui/Stages.tsx";
import type { Load } from "../ui/useLoad.ts";

const STAGES: Record<WithdrawStage, string> = {
  proving: "Preparing the withdrawal",
  sending: "Sending to Stellar",
  confirming: "Waiting for Stellar to confirm",
};

const SOURCES: Record<WithdrawSource, string> = {
  private: "Private balance",
  "deposit-address": "Deposit address",
};

const ABOUT: Record<WithdrawSource, string> = {
  private:
    "A withdrawal is public: anyone can see the amount and the address, but not that it comes from your company. An address nobody connects with you keeps it that way. Only the auditor and Terna's server could connect them.",
  "deposit-address":
    "Anyone can see this withdrawal: the amount, your deposit address and the address that receives it. If you do not want those two addresses connected, deposit the money first and withdraw it from your private balance.",
};

const RISKS: Record<WithdrawRisk, string> = {
  "own-account": "This is your deposit address. Anyone can see that the money you deposited there and this money are yours.",
  "same-amount":
    "You received or deposited exactly this amount. The same amount going in and out lets others connect the two. Another amount hides it better.",
};

interface Props {
  keys: CompanyKeys;
  pool: PoolState;
  /** USDC at the deposit address, or null when it was never activated. */
  account: Load<bigint | null>;
  onDone: () => Promise<void>;
}

interface Order {
  from: WithdrawSource;
  amount: bigint;
  recipient: string;
  risks: WithdrawRisk[];
}

/** Takes money out to any Stellar address, after showing exactly what will be sent and where. */
export function Withdraw({ keys, pool, account, onDone }: Props) {
  const [chosen, setChosen] = useState<WithdrawSource>("private");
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
  const wallet = pool.state === "ready" ? pool.wallet : null;
  const money: Record<WithdrawSource, bigint> = {
    private: pool.state === "ready" ? pool.balance : 0n,
    "deposit-address": account.state === "ready" ? (account.value ?? 0n) : 0n,
  };
  // Until both are known, the place the money comes from could change under what is being written
  const isLoading = pool.state === "opening" || pool.state === "signed-out" || account.state === "loading";
  const sources = (["private", "deposit-address"] as const).filter((source) => money[source] > 0n);
  // With money in one place only, there is nothing to choose
  const from = sources.includes(chosen) ? chosen : sources[0];

  const start = async (asked: Pick<Order, "from" | "amount" | "recipient">, send: Parameters<typeof withdrawals.start>[2]) => {
    await withdrawals.start(company, asked, send);
    // Also after an error: the money may have moved all the same
    void onDone().catch(() => undefined);
  };

  // One sent before a reload or from another tab: its end comes before the next one
  const resume = useEffectEvent(() => {
    const sent = withdrawer.pendingSend(keys);
    if (sent && !running) void start({ from: "deposit-address", ...sent }, (onStage) => withdrawer.finishSend(keys, onStage));
  });
  useEffect(() => {
    resume();
  }, [company]);

  const review = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (checking || running || !from) return;
    withdrawals.clear(company);
    const units = parseUsdc(amount);
    if (units === null || units <= 0n || units > money[from]) {
      setProblem(`Write an amount up to ${formatUsdc(money[from])} USDC.`);
      return;
    }
    setProblem("");
    setChecking(true);
    try {
      const to = recipient.trim();
      let risks: WithdrawRisk[] = [];
      if (from === "deposit-address") await withdrawer.reviewSend(keys, to);
      else if (wallet) risks = await withdrawer.review(keys, wallet, to, units);
      else return;
      setOrder({ from, amount: units, recipient: to, risks });
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setChecking(false);
    }
  };

  const withdraw = async (asked: Order) => {
    if (asked.from === "private" && !wallet) return;
    await start(asked, async (onStage) => {
      const transaction =
        asked.from === "private" && wallet
          ? await withdrawer.withdraw(keys, wallet, asked.recipient, asked.amount, onStage)
          : await withdrawer.send(keys, asked.recipient, asked.amount, onStage);
      setAmount("");
      setRecipient("");
      return transaction;
    });
    setOrder(null);
  };

  return (
    <>
      <h2>Withdraw</h2>
      {!shown && !isLoading && sources.length > 1 && (
        <fieldset className="choices" disabled={checking}>
          <legend>Where to take it from</legend>
          {sources.map((source) => (
            <label key={source} className="choice">
              <input type="radio" name="source" checked={from === source} onChange={() => { setChosen(source); }} />
              {SOURCES[source]}: {formatUsdc(money[source])} USDC
            </label>
          ))}
        </fieldset>
      )}
      {shown ? (
        <div className="form">
          <dl className="facts facts--long">
            <Fact label="Amount">{formatUsdc(shown.amount)} USDC</Fact>
            <Fact label="From">{SOURCES[shown.from]}</Fact>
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
      ) : isLoading ? (
        <p className="pending">Checking what you can withdraw…</p>
      ) : !from ? (
        <p className="lead">
          Once you have USDC here, you can send it to any Stellar address that accepts USDC, whenever you want.
        </p>
      ) : (
        <form className="form" onSubmit={(event) => void review(event)}>
          <p>{ABOUT[from]}</p>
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
