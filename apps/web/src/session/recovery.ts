const SAVED = "terna/recovery-saved/";

/** Whether this browser saw the company prove it has its recovery key. The key itself is never stored. */
export const hasSavedRecovery = (company: string): boolean => localStorage.getItem(SAVED + company) !== null;

export function markRecoverySaved(company: string): void {
  localStorage.setItem(SAVED + company, "1");
}
