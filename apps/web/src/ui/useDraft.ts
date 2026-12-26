import { useCallback, useEffect, useRef, useState } from "react";
import { dropDraft, readDraft, saveDraft, type Draft } from "../session/vault.ts";

interface UseDraft {
  /** Null while it is being read. */
  draft: Draft | null;
  save: (form: HTMLFormElement) => void;
  /** Adds something that is not on the form, or takes it out with an empty list. */
  note: (field: string, value: string[]) => void;
  drop: () => void;
}

/** What the person typed in a form, back after a reload or after leaving the page. `keep`: fields that are not on the page yet. */
export function useDraft(name: string, keep: string[] = []): UseDraft {
  const [draft, setDraft] = useState<Draft | null>(null);
  const latest = useRef<Draft>({});
  const writing = useRef(Promise.resolve());

  useEffect(() => {
    let current = true;
    void readDraft(name).then((found) => {
      if (!current) return;
      latest.current = found;
      setDraft(found);
    });
    return () => {
      current = false;
    };
  }, [name]);

  const write = (now: Draft) => {
    latest.current = now;
    // In order, so an older text never lands on top of a newer one
    writing.current = writing.current.then(() => (latest.current === now ? saveDraft(name, now) : undefined)).catch(() => undefined);
  };
  const save = (form: HTMLFormElement) => {
    const now: Draft = {};
    for (const [field, value] of new FormData(form)) if (typeof value === "string") (now[field] ??= []).push(value);
    for (const field of keep) now[field] = latest.current[field] ?? [];
    write(now);
  };
  const note = (field: string, value: string[]) => {
    write({ ...latest.current, [field]: value });
  };
  const drop = useCallback(() => {
    latest.current = {};
    void writing.current.then(() => {
      dropDraft(name);
    });
  }, [name]);
  return { draft, save, note, drop };
}
