import { expect, it, vi } from "vitest";
import { Withdrawals } from "../src/session/withdrawals.ts";

const order = { from: "private", amount: 10n, recipient: "G" } as const;

it("keeps one withdrawal at a time for a company, whatever page asks for it", async () => {
  const withdrawals = new Withdrawals();
  const changed = vi.fn();
  // The page that started it is gone
  withdrawals.subscribe(vi.fn())();
  withdrawals.subscribe(changed);
  let finish: (transaction: string) => void = () => undefined;
  const send = vi.fn(() => new Promise<string>((resolve) => (finish = resolve)));
  const first = withdrawals.start("a", order, send);
  await withdrawals.start("a", { ...order, amount: 20n }, send);
  expect(send).toHaveBeenCalledTimes(1);
  withdrawals.clear("a");
  expect(withdrawals.of("a")).toMatchObject({ ...order, stage: "proving" });
  expect(withdrawals.of("b")).toBeNull();

  finish("tx");
  await first;
  expect(withdrawals.of("a")).toMatchObject({ stage: null, transaction: "tx" });
  expect(changed).toHaveBeenCalledTimes(2);
  withdrawals.clear("a");
  expect(withdrawals.of("a")).toBeNull();
});

it("keeps why it failed, and lets the person try again", async () => {
  const withdrawals = new Withdrawals();
  const failure = new Error("no");
  await withdrawals.start("a", order, () => Promise.reject(failure));
  expect(withdrawals.of("a")).toMatchObject({ stage: null, error: failure });
  await withdrawals.start("a", order, () => Promise.resolve("tx"));
  expect(withdrawals.of("a")).toMatchObject({ transaction: "tx", error: null });
});
