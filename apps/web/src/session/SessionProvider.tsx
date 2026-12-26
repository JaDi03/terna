import { companyId, deriveCompanyKeys, recoveryKeyOf, type CompanyKeys } from "@terna/client";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { reader } from "../chain.ts";
import { savedName, saveName } from "./company-name.ts";
import { SessionContext } from "./session.ts";
import { forgetSession, isCurrent, isKept, keepSession, markBack, markLeft, restoreSession } from "./vault.ts";

const CHECK_MS = 60_000;

interface Company {
  keys: CompanyKeys;
  recoveryKey: string;
  name: string | null;
}

async function companyOf(secret: Uint8Array<ArrayBuffer>): Promise<Company> {
  const [keys, recoveryKey] = await Promise.all([deriveCompanyKeys(secret), recoveryKeyOf(secret)]);
  return { keys, recoveryKey, name: savedName(companyId(keys)) };
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [company, setCompany] = useState<Company | null>(null);
  const [restoring, setRestoring] = useState(isKept);

  useEffect(() => {
    if (!restoring) return;
    let current = true;
    restoreSession()
      .then((secret) => secret && companyOf(secret))
      .catch(() => null)
      .then((found) => {
        if (!current) return;
        setCompany(found);
        setRestoring(false);
      }, () => undefined);
    return () => {
      current = false;
    };
  }, [restoring]);

  useEffect(() => {
    window.addEventListener("pagehide", markLeft);
    window.addEventListener("pageshow", markBack);
    return () => {
      window.removeEventListener("pagehide", markLeft);
      window.removeEventListener("pageshow", markBack);
    };
  }, []);

  // Runs out with the tab open too. A company this browser could not keep only lives until a reload
  useEffect(() => {
    if (!company || !isKept()) return;
    const timer = setInterval(() => {
      if (isCurrent()) return;
      void forgetSession();
      setCompany(null);
    }, CHECK_MS);
    return () => {
      clearInterval(timer);
    };
  }, [company]);

  const keys = company?.keys;
  const rename = useCallback(
    (name: string) => {
      if (!keys) return;
      saveName(companyId(keys), name);
      setCompany((now) => (now?.keys === keys ? { ...now, name } : now));
    },
    [keys],
  );
  // The name on the contract is the one everyone else sees
  useEffect(() => {
    if (!keys) return;
    reader.supplierName(companyId(keys)).then(
      (approved) => {
        if (approved !== null) rename(approved);
      },
      () => undefined,
    );
  }, [keys, rename]);

  const value = useMemo(
    () => ({
      session: company?.keys ?? null,
      recoveryKey: company?.recoveryKey ?? null,
      name: company?.name ?? null,
      rename,
      start: async (secret: Uint8Array<ArrayBuffer>, name?: string) => {
        const found = await companyOf(secret);
        if (name !== undefined) saveName(companyId(found.keys), name);
        // Without it the company only has to sign in again after a reload
        await keepSession(secret).catch((error: unknown) => {
          console.error("session:", error);
        });
        setCompany({ ...found, name: name ?? found.name });
      },
      end: () => {
        void forgetSession();
        setCompany(null);
      },
    }),
    [company, rename],
  );
  return <SessionContext value={value}>{restoring ? null : children}</SessionContext>;
}
