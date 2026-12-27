import { createContext, useContext } from "react";

/** Puts the auditor's desk of the tour in the app, or takes it away with null. */
export const DemoAuditorContext = createContext<((token: string | null) => void) | null>(null);

export function useDemoAuditor(): (token: string | null) => void {
  const value = useContext(DemoAuditorContext);
  if (!value) throw new Error("useDemoAuditor needs DemoAuditorProvider");
  return value;
}
