import { expect, it } from "vitest";
import { createLimiter } from "./limit.js";

it("take allows max, refuses the next, allows again after windowMs, and keeps two keys apart", () => {
  let now = 0;
  const limiter = createLimiter({ max: 3, windowMs: 1000, now: () => now });
  expect([1, 2, 3].map(() => limiter.take("a"))).toEqual([true, true, true]);
  expect(limiter.take("a")).toBe(false);
  expect(limiter.take("b")).toBe(true);
  now = 999;
  expect(limiter.take("a")).toBe(false);
  now = 1000;
  expect(limiter.take("a")).toBe(true);
});
