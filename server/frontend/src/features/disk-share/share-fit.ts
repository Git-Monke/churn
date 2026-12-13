import type { DeleteSuggestion, DiskShareSummary } from "@/api/types";
import { formatRelativeAge } from "@/lib/format";

/**
 * Bytes to free before a release fits in the person's limit; 0 when it fits.
 * Mirrors the server's check: an exact fit is allowed, an unknown size (0) is
 * let through, and so is everything when usage could not be read.
 */
export function shareShortfall(
  summary: DiskShareSummary | undefined,
  sizeBytes: number,
): number {
  if (
    !summary?.enabled ||
    summary.state !== "ok" ||
    summary.limitBytes === null ||
    sizeBytes <= 0
  ) {
    return 0;
  }
  return Math.max(0, summary.usedBytes + sizeBytes - summary.limitBytes);
}

/** True when the release is larger than the limit, so no delete can help. */
export function exceedsWholeShare(summary: DiskShareSummary, sizeBytes: number): boolean {
  return summary.limitBytes !== null && sizeBytes > summary.limitBytes;
}

/** Why a title is suggested: whichever of its two dates is the later one. */
export function staleLabel(
  item: Pick<DeleteSuggestion, "lastWatchedAt" | "downloadedAt">,
  now = Date.now(),
): string | undefined {
  const { lastWatchedAt, downloadedAt } = item;
  if (
    lastWatchedAt !== undefined &&
    (downloadedAt === undefined || Date.parse(lastWatchedAt) >= Date.parse(downloadedAt))
  ) {
    return `Last watched ${formatRelativeAge(lastWatchedAt, now)}`;
  }
  return downloadedAt === undefined
    ? undefined
    : `Downloaded ${formatRelativeAge(downloadedAt, now)}`;
}
