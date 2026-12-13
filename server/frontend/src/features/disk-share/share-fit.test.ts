import { describe, expect, it } from "vitest";

import type { DiskShareSummary } from "@/api/types";
import {
  exceedsWholeShare,
  shareShortfall,
  staleLabel,
} from "@/features/disk-share/share-fit";
import { formatRelativeAge } from "@/lib/format";

const summary: DiskShareSummary = {
  enabled: true,
  state: "ok",
  userCount: 2,
  limitBytes: 100,
  usedBytes: 95,
  libraryBytes: 95,
  downloadBytes: 0,
  remainingBytes: 5,
  usedPercent: 95,
  nearLimit: true,
  customLimit: false,
};

describe("shareShortfall", () => {
  it("allows an exact fit even near the limit", () => {
    expect(shareShortfall(summary, 5)).toBe(0);
    expect(shareShortfall(summary, 6)).toBe(1);
  });

  it("counts what is already over the limit", () => {
    expect(shareShortfall({ ...summary, usedBytes: 110, remainingBytes: 0 }, 5)).toBe(15);
  });

  it("never blocks without a known size, limit or usage", () => {
    expect(shareShortfall(summary, 0)).toBe(0);
    expect(shareShortfall(undefined, 50)).toBe(0);
    expect(shareShortfall({ ...summary, limitBytes: null }, 50)).toBe(0);
    expect(shareShortfall({ ...summary, state: "unavailable" }, 50)).toBe(0);
    expect(shareShortfall({ ...summary, enabled: false }, 50)).toBe(0);
  });

  it("flags a release larger than the whole limit", () => {
    expect(exceedsWholeShare(summary, 100)).toBe(false);
    expect(exceedsWholeShare(summary, 101)).toBe(true);
  });
});

describe("staleLabel", () => {
  const now = Date.parse("2026-12-12T00:00:00Z");
  const older = "2026-09-12T00:00:00Z";
  const newer = "2026-12-02T00:00:00Z";

  it("names whichever date decided the order", () => {
    expect(staleLabel({ lastWatchedAt: older }, now)).toBe("Last watched 3 months ago");
    expect(staleLabel({ downloadedAt: older }, now)).toBe("Downloaded 3 months ago");
    expect(staleLabel({ lastWatchedAt: older, downloadedAt: newer }, now)).toBe(
      "Downloaded 10 days ago",
    );
    expect(staleLabel({ lastWatchedAt: newer, downloadedAt: older }, now)).toBe(
      "Last watched 10 days ago",
    );
  });
});

describe("formatRelativeAge", () => {
  const now = Date.parse("2026-12-12T00:00:00Z");
  const daysAgo = (days: number) =>
    formatRelativeAge(new Date(now - days * 86_400_000).toISOString(), now);

  it("moves from days to months to years", () => {
    expect(daysAgo(29)).toBe("29 days ago");
    expect(daysAgo(30)).toBe("1 month ago");
    expect(daysAgo(350)).toBe("1 year ago");
    expect(daysAgo(730)).toBe("2 years ago");
  });
});
