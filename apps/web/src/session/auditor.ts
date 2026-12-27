import type { AuditAnswer, AuditFiles, AuditorKeys, FullAudit, PricedRfq, RequestDocument, RfqReader, Stray } from "@terna/client";
import { createContext, useContext } from "react";

/** What the auditor's pages can do. They never touch a key. */
export interface AuditorDesk {
  /** False with a view key alone, which reads everything and signs nothing. */
  canSign: boolean;
  /** The newest RFQs first. */
  latest: RfqReader["latest"];
  audit: (rfq: number) => Promise<FullAudit>;
  /** What was bought, or null when this auditor cannot read it. */
  request: (hash: string) => Promise<RequestDocument | null>;
  /** The valid prices of the latest closed RFQs. */
  prices: (limit: number) => Promise<PricedRfq[]>;
  rule: (rfq: number, supplier: string, upheld: boolean) => Promise<AuditAnswer>;
  anchor: (rfq: number, seen: Pick<AuditFiles, "reportHash" | "recordHash">) => Promise<AuditAnswer>;
  /** False when the network no longer shows that deposit. */
  confirmStray: (rfq: number, supplier: string, stray: Stray) => Promise<boolean>;
}

export interface AuditorState {
  desk: AuditorDesk | null;
  setKeys: (keys: AuditorKeys | null) => void;
}

export const AuditorContext = createContext<AuditorState | null>(null);

export function useAuditor(): AuditorState {
  const value = useContext(AuditorContext);
  if (!value) throw new Error("useAuditor needs AuditorProvider");
  return value;
}
