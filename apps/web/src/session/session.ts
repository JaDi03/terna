import type { CompanyKeys } from "@terna/client";
import { createContext, useContext } from "react";

export interface SessionState {
  /** Lasts through reloads while its tab is open, up to 12 hours. */
  session: CompanyKeys | null;
  /** What the signed-in company keeps to get back in without its passkey. */
  recoveryKey: string | null;
  /** What to call the company: the name it was approved with, or the one it chose in this browser. */
  name: string | null;
  rename: (name: string) => void;
  start: (secret: Uint8Array<ArrayBuffer>, name?: string) => Promise<void>;
  end: () => void;
}

export const SessionContext = createContext<SessionState | null>(null);

export function useSession(): SessionState {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession needs SessionProvider");
  return value;
}
