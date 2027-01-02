import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { CachedReleasesResponse, ReleaseGroup, ShowRelease } from "@/api/types";
import { VersionPicker, type VersionPickerProps } from "@/features/releases/VersionPicker";

import { airedCount } from "@/features/show/aired";

import { releaseSearchQueryKey, type ReleaseSearchTarget } from "./use-release-search";

const S05E18 = "Brooklyn.Nine Nine.S05E18.1080p.WEB.x264 TBS [rarbg]";
const S05_PACK = "Brooklyn.Nine-Nine.S05.1080p.WEB-DL.x265-GROUP";

function release(overrides: Partial<ShowRelease> = {}): ShowRelease {
  return {
    id: overrides.title ?? "release",
    title: S05E18,
    sizeBytes: 2_000_000_000,
    seasonLabel: "Season 5",
    episodeLabel: "S05E18",
    multiSeason: false,
    seasonPack: false,
    approved: true,
    canGrab: true,
    recommended: false,
    rejections: [],
    mappedEpisodeCount: 1,
    tier: 2,
    tierLabel: "1080p",
    seeders: 400,
    source: "webdl",
    cam: false,
    ...overrides,
  };
}

function group(tier: number, releases: ShowRelease[]): ReleaseGroup {
  return { tier, label: `tier ${tier}`, lowSeeders: false, releases };
}

function render(
  target: Extract<ReleaseSearchTarget, { kind: "series" }>,
  groups: ReleaseGroup[],
  props: Partial<VersionPickerProps> = {},
): string {
  const response: CachedReleasesResponse = {
    kind: "series-season",
    service: "sonarr",
    targetId: target.seriesId,
    seasonNumber: target.seasonNumber,
    ...(target.episodeNumber === undefined ? {} : { episodeNumber: target.episodeNumber }),
    state: "ready",
    refreshing: false,
    releaseCount: groups.reduce((total, entry) => total + entry.releases.length, 0),
    fetchedAt: new Date().toISOString(),
    groups,
    progress: { finished: 1, total: 1, indexers: [] },
  };
  const client = new QueryClient();
  client.setQueryData(releaseSearchQueryKey(target), response);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <VersionPicker
        scope="season"
        seriesId={target.seriesId}
        seasonNumber={target.seasonNumber}
        {...(target.episodeNumber === undefined ? {} : { episodeNumber: target.episodeNumber })}
        episodeCount={22}
        primaryLabel="Download season"
        {...props}
      />
    </QueryClientProvider>,
  );
}

describe("VersionPicker season results", () => {
  it("does not offer a single episode like S05E18 under Download season when it ranks first", () => {
    const pack = release({ title: S05_PACK, episodeLabel: undefined, mappedEpisodeCount: 0, seeders: 30 });
    const html = render(
      { kind: "series", seriesId: 7, seasonNumber: 5 },
      [group(2, [release(), pack]), group(1, [release({ title: "Brooklyn.99.S05E02.720p.WEB.x264", tier: 1, episodeLabel: "S05E02" })])],
    );
    expect(html).toContain(S05_PACK);
    expect(html).not.toContain(S05E18);
    expect(html).not.toContain("Brooklyn.99.S05E02.720p.WEB.x264");
    expect(html).not.toContain(">720p<");
    expect(html).toContain("No other versions at this quality");
    expect(html).toContain("Download season");
  });

  it("keeps season packs with no parsed episode count and full-coverage batches", () => {
    const pack = release({ title: S05_PACK, episodeLabel: undefined, mappedEpisodeCount: 0 });
    const html = render(
      { kind: "series", seriesId: 7, seasonNumber: 5 },
      [group(2, [pack])],
    );
    expect(html).toContain(S05_PACK);

    const batchTitle = "Brooklyn.Nine-Nine.S05E01-E22.1080p.WEB.x264-GROUP";
    const batch = release({ title: batchTitle, episodeLabel: "S05E01–E22", mappedEpisodeCount: 22 });
    const batchHtml = render(
      { kind: "series", seriesId: 7, seasonNumber: 5 },
      [group(2, [release(), batch])],
    );
    expect(batchHtml).toContain(batchTitle);
    expect(batchHtml).not.toContain(S05E18);
    expect(batchHtml).toContain("No other versions at this quality");
  });

  it("offers a batch of every aired episode while the season is still airing", () => {
    const title = "Brooklyn.Nine-Nine.S05E01-E08.1080p.WEB.x264-GROUP";
    const batch = release({ title, episodeLabel: "S05E01–E08", mappedEpisodeCount: 8 });
    const day = 24 * 60 * 60 * 1000;
    const episodes = Array.from({ length: 10 }, (_, index) => ({
      airDate: new Date(Date.now() + (index < 8 ? -day : day)).toISOString(),
    }));
    const html = render({ kind: "series", seriesId: 7, seasonNumber: 5 }, [group(2, [batch])], {
      episodeCount: airedCount(episodes),
    });
    expect(html).toContain(title);
  });

  it("points to the single episodes when those are all a season search found", () => {
    const target = { kind: "series", seriesId: 7, seasonNumber: 5 } as const;
    expect(render(target, [group(2, [release()])])).toContain("No whole-season versions found.");
    expect(render(target, [])).toContain("No versions found.");
  });

  it("still shows S05E18 in the per-episode picker", () => {
    const pack = release({ title: S05_PACK, episodeLabel: undefined, mappedEpisodeCount: 0 });
    const html = render(
      { kind: "series", seriesId: 7, seasonNumber: 5, episodeNumber: 18 },
      [group(2, [release(), pack])],
      { primaryLabel: "Download episode" },
    );
    expect(html).toContain(S05E18);
    expect(html).toContain("Download episode");
  });
});
