import { useCallback, useEffect, useState } from "react";

export type Load<T> = { state: "loading" } | { state: "ready"; value: T } | { state: "failed" };

/** Loads on mount and again when the person comes back to the tab; keeps the last value meanwhile. */
export function useLoad<T>(load: () => Promise<T>): [Load<T>, () => void] {
  const [result, setResult] = useState<Load<T>>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    let current = true;
    load().then(
      (value) => {
        if (current) setResult({ state: "ready", value });
      },
      () => {
        if (current) setResult((last) => (last.state === "ready" ? last : { state: "failed" }));
      },
    );
    return () => {
      current = false;
    };
  }, [load, attempt]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [reload]);

  return [result, reload];
}
