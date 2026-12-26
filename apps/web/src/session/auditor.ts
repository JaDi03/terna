import type { AuditorKeys } from "@terna/client";
import { createContext, useContext } from "react";

export interface AuditorState {
  /** In memory only: they open every quote, so reloading or closing the page forgets them. */
  keys: AuditorKeys | null;
  setKeys: (keys: AuditorKeys | null) => void;
}

export const AuditorContext = createContext<AuditorState | null>(null);

export function useAuditor(): AuditorState {
  const value = useContext(AuditorContext);
  if (!value) throw new Error("useAuditor needs AuditorProvider");
  return value;
}
