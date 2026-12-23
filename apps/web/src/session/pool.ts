import { createContext, useContext } from "react";
import type { OpenPool } from "../pool/pool.ts";

/** The signed-in company's private balance, opened in the background after signing in. */
export type PoolState =
  | { state: "signed-out" | "opening" | "in-use" | "failed" }
  | { state: "ready"; wallet: OpenPool; balance: bigint };

export interface PoolContextValue {
  pool: PoolState;
  /** Reads the balance again, or opens it again after a failure. */
  refresh: () => Promise<void>;
}

export const PoolContext = createContext<PoolContextValue | null>(null);

export function usePool(): PoolContextValue {
  const value = useContext(PoolContext);
  if (!value) throw new Error("usePool needs PoolProvider");
  return value;
}
