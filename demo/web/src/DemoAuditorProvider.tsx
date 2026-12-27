import { AuditorContext, type AuditorState } from "@terna/web/session/auditor.ts";
import { localDesk } from "@terna/web/session/local-desk.ts";
import { useMemo, useState, type ReactNode } from "react";
import { DemoAuditorContext } from "./demo-auditor.ts";
import { demoDesk } from "./demo-desk.ts";

export function DemoAuditorProvider({ children }: { children: ReactNode }) {
  const [desk, setDesk] = useState<AuditorState["desk"]>(null);
  const open = useMemo(
    () => (token: string | null) => {
      setDesk(token === null ? null : demoDesk(token));
    },
    [],
  );
  // The page still takes the keys of an auditor that brings its own
  const value = useMemo(() => ({ desk, setKeys: (keys) => { setDesk(keys && localDesk(keys)); } }) satisfies AuditorState, [desk]);
  return (
    <DemoAuditorContext value={open}>
      <AuditorContext value={value}>{children}</AuditorContext>
    </DemoAuditorContext>
  );
}
