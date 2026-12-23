import { deriveCompanyKeys, recoveryKeyOf, type CompanyKeys } from "@terna/client";
import { useMemo, useState, type ReactNode } from "react";
import { SessionContext } from "./session.ts";

export function SessionProvider({ children }: { children: ReactNode }) {
  const [company, setCompany] = useState<{ keys: CompanyKeys; recoveryKey: string } | null>(null);
  const value = useMemo(
    () => ({
      session: company?.keys ?? null,
      recoveryKey: company?.recoveryKey ?? null,
      start: async (secret: Uint8Array<ArrayBuffer>) => {
        const [keys, recoveryKey] = await Promise.all([deriveCompanyKeys(secret), recoveryKeyOf(secret)]);
        setCompany({ keys, recoveryKey });
      },
      end: () => {
        setCompany(null);
      },
    }),
    [company],
  );
  return <SessionContext value={value}>{children}</SessionContext>;
}
