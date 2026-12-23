import type { CompanyKeys } from "@terna/client";
import { createContext, useContext } from "react";

export interface SessionState {
  /** Lives in memory only: closing or reloading the page signs out. */
  session: CompanyKeys | null;
  /** What the signed-in company keeps to get back in without its passkey. */
  recoveryKey: string | null;
  start: (secret: Uint8Array<ArrayBuffer>) => Promise<void>;
  end: () => void;
}

export const SessionContext = createContext<SessionState | null>(null);

export function useSession(): SessionState {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession needs SessionProvider");
  return value;
}
