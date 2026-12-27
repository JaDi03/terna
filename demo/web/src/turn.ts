import { giveBack } from "./api.ts";

/** The last loan this browser took, whichever its tab. */
const KEY = "terna-demo/turn";
/** Held by the tab whose tour is under way. The browser lets go of it when the tab closes. */
const LOCK = "terna-demo/tour";

export const rememberTurn = (token: string): void => {
  localStorage.setItem(KEY, token);
};

/** Marks this tab as the one with the tour, until the function it gives is called. */
export function holdTurn(): () => void {
  const ended = new AbortController();
  void navigator.locks.request(
    LOCK,
    () =>
      new Promise<void>((resolve) => {
        if (ended.signal.aborted) resolve();
        ended.signal.addEventListener("abort", () => {
          resolve();
        });
      }),
  );
  return () => {
    ended.abort();
  };
}

/** Gives back the companies a closed tab of this browser left borrowed. False while another tab is using them. */
export async function clearTurn(): Promise<boolean> {
  const { held } = await navigator.locks.query();
  if (held?.some(({ name }) => name === LOCK)) return false;
  const token = localStorage.getItem(KEY);
  if (token === null) return true;
  // Without an answer they come back on their own in three minutes
  await giveBack(token).catch(() => undefined);
  localStorage.removeItem(KEY);
  return true;
}
