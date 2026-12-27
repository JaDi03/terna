import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { tidyNotes } from "@terna/client";
import { caller, network, reader, server, settler } from "../chain.ts";
import { openPool } from "../pool/pool.ts";
import { PoolSession } from "../pool/pool-session.ts";
import { PoolContext, type PoolState } from "./pool.ts";
import { useSession } from "./session.ts";

/** How far back to look for payments whose notice did not arrive. */
const RECENT_RFQS = 50;

export function PoolProvider({ children }: { children: ReactNode }) {
  const { session } = useSession();
  const [pool, setPool] = useState<PoolState>({ state: "signed-out" });
  const [attempt, setAttempt] = useState(0);
  const open = useRef<PoolSession | null>(null);

  useEffect(() => {
    if (!session) return;
    const current = new PoolSession({
      open: () => openPool(session, network),
      collect: async (wallet) => {
        const { rfqs } = await reader.latest(RECENT_RFQS);
        await settler.collectPayments(session, wallet, rfqs);
      },
      tidy: (wallet) => tidyNotes(caller, network, server, session, wallet),
      show: setPool,
    });
    open.current = current;
    // Waits a tick, so a mount that React undoes at once never opens the database
    const timer = setTimeout(() => void current.start(), 0);
    return () => {
      clearTimeout(timer);
      // The SDK complains when it is still reading; its database is free by then
      void current.stop().catch(() => undefined);
      open.current = null;
      setPool({ state: "signed-out" });
    };
  }, [session, attempt]);

  const refresh = useCallback(async () => {
    if (!(await open.current?.refresh())) setAttempt((n) => n + 1);
  }, []);

  const value = useMemo(() => ({ pool, refresh }), [pool, refresh]);
  return <PoolContext value={value}>{children}</PoolContext>;
}
