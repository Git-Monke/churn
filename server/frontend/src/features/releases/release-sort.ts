import type { ShowRelease } from "@/api/types";

/**
 * How the version picker orders the releases in a quality tier.
 *
 * `direct` keeps the backend's order (direct play first, then seeders), which
 * suits watching: the top result plays without the server converting it.
 * `seeders` re-sorts the same releases by swarm health, for getting the
 * download done fast and fixing playback afterwards.
 */
export type ReleaseSort = "direct" | "seeders";

export const RELEASE_SORT_OPTIONS: ReadonlyArray<{ value: ReleaseSort; label: string }> = [
  { value: "direct", label: "Direct play first" },
  { value: "seeders", label: "Most seeders" },
];

/**
 * Order a tier's releases for `sort`. Usenet releases have no seeders and sort
 * last; cinema recordings (cam/telesync) stay below every proper rip either way.
 */
export function orderReleases(releases: ShowRelease[], sort: ReleaseSort): ShowRelease[] {
  if (sort === "direct") {
    return releases;
  }

  return [...releases].sort((left, right) => {
    const available = Number(right.canGrab === true) - Number(left.canGrab === true);
    if (available !== 0) {
      return available;
    }
    const cam = Number(left.cam === true) - Number(right.cam === true);
    if (cam !== 0) {
      return cam;
    }
    const seeders = (right.seeders ?? -1) - (left.seeders ?? -1);
    if (seeders !== 0) {
      return seeders;
    }
    const size = left.sizeBytes - right.sizeBytes;
    if (size !== 0) {
      return size;
    }
    return (left.ageHours ?? Number.POSITIVE_INFINITY) - (right.ageHours ?? Number.POSITIVE_INFINITY);
  });
}
