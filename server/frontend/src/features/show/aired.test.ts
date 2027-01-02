import { expect, it } from "vitest";

import { airedCount } from "@/features/show/aired";

it("leaves out episodes still to come, and keeps those without a date", () => {
  const now = Date.parse("2026-06-10T00:00:00Z");
  const episodes = [{ airDate: "2026-06-01T01:00:00Z" }, { airDate: "2026-06-20T01:00:00Z" }, {}];
  expect(airedCount(episodes, now)).toBe(2);
});
