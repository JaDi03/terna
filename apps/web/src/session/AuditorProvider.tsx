import type { AuditorKeys } from "@terna/client";
import { useMemo, useState, type ReactNode } from "react";
import { AuditorContext } from "./auditor.ts";
import { localDesk } from "./local-desk.ts";

export function AuditorProvider({ children }: { children: ReactNode }) {
  // In memory only: they open every quote, so reloading or closing the page forgets them
  const [keys, setKeys] = useState<AuditorKeys | null>(null);
  const value = useMemo(() => ({ desk: keys && localDesk(keys), setKeys }), [keys]);
  return <AuditorContext value={value}>{children}</AuditorContext>;
}
