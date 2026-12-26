import type { AuditorKeys } from "@terna/client";
import { useMemo, useState, type ReactNode } from "react";
import { AuditorContext } from "./auditor.ts";

export function AuditorProvider({ children }: { children: ReactNode }) {
  const [keys, setKeys] = useState<AuditorKeys | null>(null);
  const value = useMemo(() => ({ keys, setKeys }), [keys]);
  return <AuditorContext value={value}>{children}</AuditorContext>;
}
