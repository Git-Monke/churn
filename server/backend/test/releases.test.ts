import { describe, expect, it } from "vitest";

import {
  findRelease,
  releaseId,
  releaseMatchesEpisode,
  releaseMatchesSeason,
  releaseSeasonNumbers,
  groupShowReleases,
  toReleaseGroups,
  toShowReleases,
} from "../src/releases.js";
import { PLAYBACK_RANK } from "../src/release-compat.js";
import type { ServarrRelease } from "../src/upstream/servarr.js";

function release(overrides: Partial<ServarrRelease> = {}): ServarrRelease {
  return {
    guid: "magnet:?xt=urn:btih:abc",
    indexerId: 1,
    indexer: "Indexer",
    title: "Example.Show.S01.720p",
    size: 1_000_000_000,
    quality: { quality: { id: 4, name: "HDTV-720p" } },
    seasonNumber: 1,
    approved: false,
    rejected: true,
    downloadAllowed: false,
    rejections: ["Quality Unknown is not wanted in profile"],
    mappedEpisodeInfo: [{ id: 10, seasonNumber: 1, episodeNumber: 1 }],
    languages: [{ id: 1, name: "English" }],
    protocol: "torrent",
    downloadUrl: "https://sonarr.test/1/download",
    ...overrides,
  };
}

describe("show releases", () => {
  it("reports what the release name says about playback", () => {
    const [hd] = toShowReleases([
      release({
        title: "Example.Show.S01E01.1080p.WEB-DL.AV1.Opus-GROUP",
        approved: true,
        rejected: false,
        downloadAllowed: true,
      }),
    ]);
    expect(hd?.playback).toEqual({ rank: PLAYBACK_RANK.unlikely, codec: "AV1" });
  });

  it("prefers automatic releases, then grab-able overrides by size", () => {
    const automatic = release({
      guid: "automatic",
      indexerId: 2,
      title: "Example.Show.S01E01.1080p",
      size: 2_000_000_000,
      approved: true,
      rejected: false,
      downloadAllowed: true,
      rejections: [],
      mappedEpisodeInfo: [],
    });
    const largePack = release({
      guid: "large",
      title: "Example.Show.S01-03",
      size: 20_000_000_000,
      rejections: ["Multi-season releases are not supported"],
    });
    const smallPack = release({
      guid: "small",
      title: "Example.Show.S01-02",
      size: 8_000_000_000,
      rejections: ["Multi-season releases are not supported"],
    });
    const unmappable = release({
      guid: "unmappable",
      indexerId: 3,
      title: "Example.Show.S01-S05",
      size: 40_000_000_000,
      mappedEpisodeInfo: [],
    });

    const result = toShowReleases([unmappable, largePack, smallPack, automatic]);

    expect(result.map((item) => item.title)).toEqual([
      "Example.Show.S01E01.1080p",
      "Example.Show.S01-02",
      "Example.Show.S01-03",
      "Example.Show.S01-S05",
    ]);
    expect(result[0]).toMatchObject({ approved: true, canGrab: true, recommended: true });
    expect(result[1]).toMatchObject({
      multiSeason: true,
      seasonLabel: "Seasons 1\u20132",
      canGrab: true,
      recommended: false,
    });
    expect(result[3]).toMatchObject({ canGrab: true, recommended: false });
  });

  it("only enables Download for a release with a direct source", () => {
    const result = toShowReleases([
      release({
        guid: "https://example.test/landing-page",
        downloadUrl: undefined,
        magnetUrl: undefined,
      }),
    ]);

    expect(result[0]).toMatchObject({ canGrab: false });
  });

  it("recommends the smallest mapped pack when no release is automatic", () => {
    const result = toShowReleases([
      release({ guid: "large", title: "Example.Show.S01-05", size: 20_000_000_000 }),
      release({ guid: "small", title: "Example.Show.S01-02", size: 8_000_000_000 }),
    ]);

    expect(result.map((item) => item.title)).toEqual([
      "Example.Show.S01-02",
      "Example.Show.S01-05",
    ]);
    expect(result[0]?.recommended).toBe(true);
  });

  it("recovers a multi-season range when Sonarr reports one season", () => {
    expect(
      releaseSeasonNumbers(
        release({ title: "Show.S01-03", seasonNumber: 1, seasonNumbers: [1] }),
      ),
    ).toEqual([1, 2, 3]);
    expect(
      releaseSeasonNumbers(release({ title: "Show.S04-S06", seasonNumber: 4 })),
    ).toEqual([4, 5, 6]);
  });

  it("keeps only releases that can satisfy the requested season", () => {
    expect(releaseMatchesSeason(release({ title: "Show.S01E01" }), 1)).toBe(true);
    expect(releaseMatchesSeason(release({ title: "Show.S01E01" }), 2)).toBe(false);
    expect(releaseMatchesSeason(release({ title: "Show.S01-03" }), 2)).toBe(true);
    expect(releaseMatchesSeason(release({ title: "Show.S01-S05", mappedEpisodeInfo: [] }), 5)).toBe(true);
    expect(
      releaseMatchesSeason(
        release({ title: "Show.S10E06", seasonNumber: 10, mappedEpisodeInfo: [] }),
        1,
      ),
    ).toBe(false);
  });

  it("labels and matches single-episode releases", () => {
    const episode = release({
      guid: "episode",
      title: "Example.Show.S07E01.1080p",
      seasonNumber: 7,
      episodeNumbers: [1],
      mappedEpisodeInfo: [{ id: 70, seasonNumber: 7, episodeNumber: 1 }],
    });
    const otherEpisode = release({
      guid: "other",
      title: "Example.Show.S07E02.1080p",
      seasonNumber: 7,
      episodeNumbers: [2],
      mappedEpisodeInfo: [{ id: 71, seasonNumber: 7, episodeNumber: 2 }],
    });

    expect(releaseMatchesEpisode(episode, 7, 1)).toBe(true);
    expect(releaseMatchesEpisode(otherEpisode, 7, 1)).toBe(false);
    expect(
      releaseMatchesEpisode(
        release({ title: "Show.S07", seasonNumber: 7, episodeNumbers: [], mappedEpisodeInfo: [] }),
        7,
        1,
      ),
    ).toBe(false);

    const mapped = toShowReleases([episode, otherEpisode]);
    expect(mapped[0]).toMatchObject({ episodeLabel: "S07E01", seasonLabel: "Season 7", seasonPack: false });
    expect(mapped[1]).toMatchObject({ episodeLabel: "S07E02", seasonLabel: "Season 7", seasonPack: false });
    const pack = toShowReleases([
      release({
        guid: "pack",
        title: "Example.Show.S07.1080p",
        seasonNumber: 7,
        episodeNumbers: [],
        mappedEpisodeInfo: [],
        fullSeason: true,
      }),
    ]);
    expect(pack[0]).toMatchObject({ seasonLabel: "Season 7", seasonPack: true, multiSeason: false });
  });

  it("builds opaque ids and finds the original release", () => {
    const item = release();
    const id = releaseId(item);

    expect(id).toMatch(/^[a-f0-9]{24}$/);
    expect(id).not.toContain("magnet");
    expect(findRelease([item], id ?? "")).toBe(item);
    expect(findRelease([item], "0".repeat(24))).toBeUndefined();
    expect(releaseId({ guid: "", indexerId: 1 })).toBeNull();
  });
});


describe("cached release groups", () => {
  it("groups populated quality tiers and sorts by seeders", () => {
    const groups = toReleaseGroups([
      release({
        guid: "sd",
        title: "Example.Show.S01.480p",
        quality: { quality: { name: "SDTV" } },
        seeders: 10,
        size: 1_000,
      }),
      release({
        guid: "720-a",
        title: "Example.Show.S01.720p",
        quality: { quality: { name: "HDTV-720p" } },
        seeders: 2,
        size: 2_000,
      }),
      release({
        guid: "720-b",
        title: "Example.Show.S01.720p.PROPER",
        quality: { quality: { name: "WEBDL-720p" } },
        seeders: 80,
        size: 3_000,
      }),
      release({
        guid: "2160",
        title: "Example.Show.S01.2160p",
        quality: { quality: { name: "WEBDL-2160p" } },
        seeders: 4,
        size: 4_000,
      }),
    ]);

    expect(groups.map((group) => group.label)).toEqual(["480p", "720p", "2160p"]);
    expect(groups[1]?.releases.map((item) => item.title)).toEqual([
      "Example.Show.S01.720p.PROPER",
      "Example.Show.S01.720p",
    ]);
    expect(groups[1]?.maxSeeders).toBe(80);
    expect(groups[1]?.lowSeeders).toBe(false);
    expect(groups[2]?.lowSeeders).toBe(true);
  });

  it("shows a multi-season pack in every season group", () => {
    const pack = release({
      guid: "pack",
      title: "Example.Show.S01-05.1080p",
      seasonNumber: 1,
      seasonNumbers: [1],
      quality: { quality: { name: "WEBDL-1080p" } },
      seeders: 60,
    });
    const first = groupShowReleases(toShowReleases([pack]));
    expect(first).toHaveLength(1);
    expect(releaseSeasonNumbers(pack)).toEqual([1, 2, 3, 4, 5]);
  });
});


describe("movie release groups", () => {
  it("keeps overrideable quality rejections but hides unmatchable movies", () => {
    const qualityReject = release({
      guid: "quality",
      title: "Kung.Fu.Panda.3.2016.1080p.BluRay",
      quality: { quality: { name: "Bluray-1080p" } },
      approved: false,
      rejected: true,
      downloadAllowed: false,
      rejections: ["Quality Bluray-1080p is not wanted in profile"],
      mappedEpisodeInfo: undefined,
      seeders: 90,
    });
    const unknownMovie = release({
      guid: "unknown",
      title: "Kung.Fu.Panda.Secrets.of.the.Scroll.2016.1080p",
      quality: { quality: { name: "WEBDL-1080p" } },
      approved: false,
      rejected: true,
      downloadAllowed: false,
      rejections: ["Unknown Movie. Unable to match to correct movie using release title."],
      mappedEpisodeInfo: undefined,
      seeders: 200,
    });

    const groups = toReleaseGroups([qualityReject, unknownMovie], "movie");
    expect(groups).toHaveLength(1);
    expect(groups[0]?.label).toBe("1080p");
    expect(groups[0]?.releases.map((item) => item.title)).toEqual([
      "Kung.Fu.Panda.3.2016.1080p.BluRay",
    ]);
  });
});

describe("release order within a tier", () => {
  function movieRelease(guid: string, title: string, seeders: number): ServarrRelease {
    return release({
      guid,
      title,
      quality: { quality: { name: "WEBDL-1080p" } },
      approved: true,
      rejected: false,
      rejections: [],
      mappedEpisodeInfo: undefined,
      seeders,
    });
  }

  it("offers a healthy release that plays directly before a better-seeded AV1 release", () => {
    const groups = toReleaseGroups(
      [
        movieRelease("dead", "Movie.2001.1080p.WEB-DL.H264-OTHER", 1),
        movieRelease("av1", "Movie.2001.1080p.WEB-DL.AV1-GROUP", 500),
        movieRelease("x264", "Movie.2001.1080p.WEB-DL.x264-GROUP", 20),
      ],
      "movie",
    );

    expect(groups[0]?.releases.map((item) => item.title)).toEqual([
      "Movie.2001.1080p.WEB-DL.x264-GROUP",
      "Movie.2001.1080p.WEB-DL.AV1-GROUP",
      "Movie.2001.1080p.WEB-DL.H264-OTHER",
    ]);
  });
});

describe("cinema recordings in the chooser", () => {
  it("tags them and sorts them after every proper rip in the tier", () => {
    const groups = groupShowReleases(
      toShowReleases([
        release({
          guid: "magnet:?xt=urn:btih:ts",
          title: "Example.Show.S01.1080p.TELESYNC.x264",
          quality: { quality: { id: 9, name: "HDTV-1080p", resolution: 1080 } },
          seeders: 900,
          approved: true,
          rejected: false,
        }),
        release({
          guid: "magnet:?xt=urn:btih:web",
          title: "Example.Show.S01.1080p.WEB-DL.H264",
          quality: { quality: { id: 3, name: "WEBDL-1080p", resolution: 1080 } },
          seeders: 12,
          approved: true,
          rejected: false,
        }),
      ]),
    );
    const releases = groups.flatMap((group) => group.releases);
    expect(releases.map((item) => [item.source, item.cam])).toEqual([
      ["webdl", false],
      ["telesync", true],
    ]);
    expect(releases.find((item) => item.recommended)?.cam).toBe(false);
  });
});
