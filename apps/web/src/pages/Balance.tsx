import {
  companyId,
  depositToPool,
  formatUsdc,
  parseUsdc,
  usdcBalance,
  type CallStage,
  type CompanyKeys,
} from "@terna/client";
import { useCallback, useState, useSyncExternalStore, type SyntheticEvent } from "react";
import { Link } from "react-router";
import { caller, network, server, transactionUrl, withdrawals } from "../chain.ts";
import { hasSavedRecovery } from "../session/recovery.ts";
import { usePool, type PoolState } from "../session/pool.ts";
import { useSession } from "../session/session.ts";
import { explain } from "../ui/problems.ts";
import { Stages } from "../ui/Stages.tsx";
import { useLoad } from "../ui/useLoad.ts";
import { RecoveryKeyAgain, SaveRecoveryKey } from "./RecoveryKey.tsx";
import { Withdraw } from "./Withdraw.tsx";

type DepositStage = "proving" | CallStage;

const STAGES: Record<DepositStage, string> = {
  proving: "Preparing the private deposit",
  sending: "Sending to Stellar",
  confirming: "Waiting for Stellar to confirm",
};

const FAUCET = "https://faucet.circle.com";

export function Balance() {
  const { session, recoveryKey } = useSession();
  if (!session || !recoveryKey) {
    return (
      <section className="page">
        <h1>Balance</h1>
        <p className="lead">Sign in to see your company's private balance.</p>
        <Link className="button button--primary" to="/company">
          Sign in
        </Link>
      </section>
    );
  }
  return <Funds keys={session} recoveryKey={recoveryKey} />;
}

function Funds({ keys, recoveryKey }: { keys: CompanyKeys; recoveryKey: string }) {
  const company = companyId(keys);
  const [saved, setSaved] = useState(() => hasSavedRecovery(company));
  const { pool, refresh } = usePool();
  const address = keys.account.publicKey();
  const load = useCallback(() => usdcBalance(caller, network, address), [address]);
  const [available, reload] = useLoad(load);
  const withdrawal = useSyncExternalStore(withdrawals.subscribe, () => withdrawals.of(company));

  return (
    <section className="page">
      <h1>Balance</h1>
      <Private pool={pool} onRetry={() => void refresh()} />
      {available.state === "failed" && (
        <div className="notice" role="alert">
          <p>Your account could not be read. Your money is not affected.</p>
          <button type="button" className="button" onClick={reload}>
            Try again
          </button>
        </div>
      )}
      {!saved && <SaveRecoveryKey company={company} recoveryKey={recoveryKey} onSaved={() => { setSaved(true); }} />}
      {saved && available.state === "ready" && available.value === null && (
        <Activate keys={keys} onDone={reload} />
      )}
      {saved && available.state === "ready" && available.value !== null && (
        <>
          <h2>Add funds</h2>
          <p className="lead">
            Send USDC on Stellar to this address, then move it to your private balance.{" "}
            <a href={FAUCET} target="_blank" rel="noreferrer">
              Get test USDC
            </a>
          </p>
          <p className="lead">
            Anyone can see this deposit, but not what you do with the money later. A round amount, added days before you
            need it, keeps your quotes and payments apart from it.
          </p>
          <dl className="facts facts--long">
            <div>
              <dt>Your deposit address</dt>
              <dd>{address}</dd>
            </div>
            <div>
              <dt>Received, not private yet</dt>
              <dd>{formatUsdc(available.value)} USDC</dd>
            </div>
          </dl>
          {pool.state === "ready" && (
            <Deposit
              keys={keys}
              pool={pool}
              available={available.value}
              onDone={async () => {
                reload();
                await refresh();
              }}
            />
          )}
        </>
      )}
      {pool.state === "ready" && (pool.balance > 0n || withdrawal) && (
        <Withdraw
          keys={keys}
          pool={pool}
          onDone={async () => {
            reload();
            await refresh();
          }}
        />
      )}
      {saved && <RecoveryKeyAgain company={company} recoveryKey={recoveryKey} />}
    </section>
  );
}

function Private({ pool, onRetry }: { pool: PoolState; onRetry: () => void }) {
  if (pool.state === "ready") {
    return (
      <>
        <p className="amount">{formatUsdc(pool.balance)} USDC</p>
        <p className="lead">Only your company and the auditor can see it. Security deposits and payments come out of it.</p>
      </>
    );
  }
  if (pool.state === "opening" || pool.state === "signed-out") {
    return <p className="pending">Opening your private balance…</p>;
  }
  return (
    <div className="notice" role="alert">
      <p>
        {pool.state === "in-use"
          ? "Terna is open in another tab. Close that one, then try again here."
          : "Your private balance could not be opened. Your money is not affected."}
      </p>
      <button type="button" className="button" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

function Activate({ keys, onDone }: { keys: CompanyKeys; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  const activate = async () => {
    setBusy(true);
    setProblem("");
    try {
      await server.openAccount(keys, keys.account, { usdc: true });
      onDone();
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <p className="lead">Activate your balance to receive USDC. It is free.</p>
      <button type="button" className="button button--primary" disabled={busy} onClick={() => void activate()}>
        {busy ? "Activating…" : "Activate balance"}
      </button>
      <p className="problem" role="alert">
        {problem}
      </p>
    </>
  );
}

interface DepositProps {
  keys: CompanyKeys;
  pool: Extract<PoolState, { state: "ready" }>;
  available: bigint;
  onDone: () => Promise<void>;
}

function Deposit({ keys, pool, available, onDone }: DepositProps) {
  const [stage, setStage] = useState<DepositStage | null>(null);
  const [problem, setProblem] = useState("");
  const [transaction, setTransaction] = useState("");
  const { minAmount, maxAmount } = network;

  if (available < minAmount && !transaction) {
    return <p>The smallest deposit is {formatUsdc(minAmount)} USDC.</p>;
  }

  const deposit = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (stage) return;
    const value = new FormData(event.currentTarget).get("amount");
    const amount = typeof value === "string" ? parseUsdc(value.trim()) : null;
    const most = available < maxAmount ? available : maxAmount;
    if (amount === null || amount < minAmount || amount > most) {
      setProblem(`Write an amount between ${formatUsdc(minAmount)} and ${formatUsdc(most)} USDC.`);
      return;
    }
    setProblem("");
    setTransaction("");
    setStage("proving");
    try {
      setTransaction(await depositToPool(caller, network, keys.account, pool.wallet, amount, setStage));
      // The deposit is in whatever happens here
      await onDone().catch(() => undefined);
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setStage(null);
    }
  };

  return (
    <form className="form" onSubmit={(event) => void deposit(event)}>
      <fieldset disabled={stage !== null}>
        <label>
          Amount to deposit, in USDC
          <input name="amount" required inputMode="decimal" autoComplete="off" />
        </label>
        <button type="submit" className="button button--primary">
          {stage ? "Depositing…" : "Deposit"}
        </button>
      </fieldset>
      {stage && <Stages labels={STAGES} now={stage} />}
      <p className="problem" role="alert">
        {problem}
      </p>
      {transaction && !stage && (
        <p>
          Deposited.{" "}
          <a href={transactionUrl(transaction)} target="_blank" rel="noreferrer">
            View transaction
          </a>
        </p>
      )}
    </form>
  );
}
