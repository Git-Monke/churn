import { describe, expect, it } from "vitest";

import type { ShowRelease } from "@/api/types";

import { orderReleases } from "./release-sort";

function release(overrides: Partial<ShowRelease> = {}): ShowRelease {
  return {
    id: "release",
    title: "Some.Movie.2019.1080p.BluRay.x264-GROUP",
    sizeBytes: 8_000_000_000,
    seasonLabel: "",
    seasonPack: false,
    multiSeason: false,
    approved: true,
    canGrab: true,
    recommended: false,
    rejections: [],
    mappedEpisodeCount: 1,
    source: "bluray",
    cam: false,
    ...overrides,
  };
}

const titles = (releases: ShowRelease[]) => releases.map((item) => item.id);

describe("orderReleases", () => {
  it("keeps the backend order for direct play", () => {
    const releases = [release({ id: "a", seeders: 3 }), release({ id: "b", seeders: 900 })];
    expect(orderReleases(releases, "direct")).toBe(releases);
  });

  it("sorts by seeders without mutating the input", () => {
    const releases = [release({ id: "a", seeders: 3 }), release({ id: "b", seeders: 900 })];
    expect(titles(orderReleases(releases, "seeders"))).toEqual(["b", "a"]);
    expect(titles(releases)).toEqual(["a", "b"]);
  });

  it("breaks seeder ties on smaller size, then newest", () => {
    const ordered = orderReleases(
      [
        release({ id: "big", seeders: 40, sizeBytes: 9_000 }),
        release({ id: "newest", seeders: 40, sizeBytes: 5_000, ageHours: 2 }),
        release({ id: "oldest", seeders: 40, sizeBytes: 5_000, ageHours: 30 }),
        release({ id: "smallest", seeders: 40, sizeBytes: 3_000 }),
      ],
      "seeders",
    );
    expect(titles(ordered)).toEqual(["smallest", "newest", "oldest", "big"]);
  });

  it("puts usenet releases, which have no seeders, last", () => {
    const ordered = orderReleases(
      [
        release({ id: "usenet", protocol: "usenet", seeders: undefined }),
        release({ id: "torrent", protocol: "torrent", seeders: 1 }),
      ],
      "seeders",
    );
    expect(titles(ordered)).toEqual(["torrent", "usenet"]);
  });

  it("puts blocked releases last even when they have more seeders", () => {
    const ordered = orderReleases(
      [
        release({ id: "blocked", seeders: 900, canGrab: false, downloadDetail: "blocked" }),
        release({ id: "available", seeders: 3 }),
      ],
      "seeders",
    );
    expect(titles(ordered)).toEqual(["available", "blocked"]);
  });

  it("keeps cinema recordings last when sorting by seeders", () => {
    const releases = [
      release({ id: "ts", seeders: 900, source: "telesync", cam: true }),
      release({ id: "web", seeders: 12, source: "webdl" }),
    ];
    expect(titles(orderReleases(releases, "seeders"))).toEqual(["web", "ts"]);
  });
});
