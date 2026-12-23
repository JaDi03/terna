/** Keeps an answer for `ms` and asks once at a time. When asking fails, the last answer stands, if there is one. */
export function cached<T>(ask: () => Promise<T>, ms: number, now: () => number = Date.now): () => Promise<T> {
  let last: { answer: T } | null = null;
  let until = -Infinity;
  let asking: Promise<T> | null = null;
  return () => {
    if (last && now() < until) return Promise.resolve(last.answer);
    asking ??= ask()
      .then(
        (answer) => {
          last = { answer };
          return answer;
        },
        (error: unknown) => {
          if (!last) throw error;
          console.error("reading the network:", error instanceof Error ? error.message : "unknown error");
          return last.answer;
        },
      )
      .finally(() => {
        until = now() + ms;
        asking = null;
      });
    return asking;
  };
}
