import { beforeEach, expect, it, vi } from "vitest";

const { simulate, send } = vi.hoisted(() => ({ simulate: vi.fn<() => Promise<unknown>>(), send: vi.fn() }));

// The network is a stand-in. What sends a call for real is `send`
vi.mock("@terna/client", async (original) => ({
  ...(await original<typeof import("@terna/client")>()),
  closeSignature: () => Promise.resolve(new Uint8Array(96)),
  ContractCaller: class {
    rpc = { simulateTransaction: simulate };
    call(...args: unknown[]): unknown {
      return send(...args);
    }
  },
}));
vi.mock("@terna/web/chain.ts", async () => {
  const { testnet } = await import("@terna/client");
  return { network: testnet, reader: { rfq: () => Promise.resolve({ drandRound: 35_178_742n }) }, server: {} };
});

const { attempt } = await import("../src/cheats.ts");
const refusal = (code: number) => ({ error: `HostError: Error(Contract, #${String(code)})\n\nEvent log` });

beforeEach(() => {
  vi.useFakeTimers();
  simulate.mockReset();
  send.mockReset();
});

it("gives the contract's reason to refuse", async () => {
  simulate.mockResolvedValue(refusal(18));
  expect(await attempt("early", 9, null)).toBe(18);
});

it("sends nothing, even when the contract would let it through", async () => {
  simulate.mockResolvedValue({ transactionData: "", result: { auth: [] } });
  expect(await attempt("early", 9, null)).toBeNull();
  expect(simulate).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
});

it("asks again when the node is a step behind", async () => {
  simulate.mockResolvedValueOnce(refusal(11)).mockResolvedValue(refusal(18));
  const answer = attempt("early", 9, null);
  await vi.advanceTimersByTimeAsync(2000);
  expect(await answer).toBe(18);
});

it("does not take a failure of the network for a refusal", async () => {
  simulate.mockResolvedValue({ error: "resource limit exceeded" });
  await expect(attempt("early", 9, null)).rejects.toThrow("resource limit exceeded");
});
