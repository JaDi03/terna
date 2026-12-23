import { expect, it, vi } from "vitest";
import { cached } from "../src/cached.ts";

it("asks once for everyone, again when the answer is old, and keeps the last one when asking fails", async () => {
  vi.spyOn(console, "error").mockReturnValue();
  let now = 0;
  const ask = vi.fn(() => Promise.resolve(["a"]));
  const read = cached(ask, 1000, () => now);
  expect(await Promise.all([read(), read()])).toEqual([["a"], ["a"]]);
  expect(await read()).toEqual(["a"]);
  expect(ask).toHaveBeenCalledTimes(1);
  now = 1000;
  ask.mockRejectedValueOnce(new Error("down"));
  expect(await read()).toEqual(["a"]);
  now = 2000;
  ask.mockResolvedValueOnce(["b"]);
  expect(await read()).toEqual(["b"]);
  // Not knowing is not the same as knowing there are none
  await expect(cached(() => Promise.reject(new Error("down")), 1000)()).rejects.toThrow("down");
});
