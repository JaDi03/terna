/** Passes a request for the pool's events on to the bootnode, and its answer back. */
export type History = (request: string) => Promise<{ status: number; body: string }>;

export const bootnodeAt =
  (url: string): History =>
  async (request) => {
    const answer = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: request,
      signal: AbortSignal.timeout(15_000),
    });
    return { status: answer.status, body: await answer.text() };
  };
