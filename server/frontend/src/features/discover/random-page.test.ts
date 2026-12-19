import { describe, expect, it } from "vitest";

import { randomOtherPage } from "./random-page";

describe("randomOtherPage", () => {
  it("returns 1 when there is only one page", () => {
    expect(randomOtherPage(1, 1, () => 0.5)).toBe(1);
    expect(randomOtherPage(1, 0, () => 0.5)).toBe(1);
  });

  it("maps deterministic rolls around the current page", () => {
    expect(randomOtherPage(3, 5, () => 0)).toBe(1);
    expect(randomOtherPage(3, 5, () => 0.25)).toBe(2);
    expect(randomOtherPage(3, 5, () => 0.5)).toBe(4);
    expect(randomOtherPage(3, 5, () => 0.99)).toBe(5);
    expect(randomOtherPage(3, 5, () => 1)).toBe(5);
    expect(randomOtherPage(5, 5, () => 0)).toBe(1);
  });

  it("never returns the current page and stays in range", () => {
    for (let pageCount = 2; pageCount <= 6; pageCount += 1) {
      for (let current = 1; current <= pageCount; current += 1) {
        for (let step = 0; step < 20; step += 1) {
          const next = randomOtherPage(current, pageCount, () => step / 20);
          expect(next).toBeGreaterThanOrEqual(1);
          expect(next).toBeLessThanOrEqual(pageCount);
          expect(next).not.toBe(current);
        }
      }
    }
  });
});
