import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { until } from "../src/ui/until.ts";

const done = vi.fn<() => Promise<boolean>>();
const failed = vi.fn<() => Promise<boolean>>();
const end = async () => {
  const result = until(done, failed);
  await vi.runAllTimersAsync();
  return result;
};

beforeEach(() => {
  vi.useFakeTimers();
  done.mockReset().mockResolvedValue(false);
  failed.mockReset().mockResolvedValue(false);
});
afterEach(() => {
  vi.useRealTimers();
});

it("says that it was refused as soon as the network shows that it failed", async () => {
  failed.mockResolvedValueOnce(false).mockResolvedValue(true);
  expect(await end()).toBe("refused");
  expect(failed).toHaveBeenCalledTimes(2);
});

it("asks again when the network does not answer, and never takes that as an end", async () => {
  done.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(false).mockResolvedValue(true);
  failed.mockRejectedValueOnce(new Error("down"));
  expect(await end()).toBe("done");
});

it("does not guess when neither shows", async () => {
  expect(await end()).toBe("unknown");
});
