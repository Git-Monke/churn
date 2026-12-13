import { describe, expect, it } from "vitest";

import {
  isAnimeRelease,
  isAnimeSeries,
  parseAnimeRelease,
  type AnimeSeries,
} from "../src/anime-release.js";

/** Seasons of the given lengths, numbered from the start of the show as well. */
function show(title: string, year: number, ...lengths: number[]): AnimeSeries {
  let absolute = 0;
  return {
    title,
    year,
    seasons: lengths.map((_, index) => index + 1),
    episodes: [
      { seasonNumber: 0, episodeNumber: 1 },
      ...lengths.flatMap((length, index) =>
        Array.from({ length }, (_, episode) => ({
          seasonNumber: index + 1,
          episodeNumber: episode + 1,
          absoluteEpisodeNumber: ++absolute,
        })),
      ),
    ],
  };
}

const kenshin = show("Rurouni Kenshin: Trust & Betrayal", 1999, 4);
const frieren = show("Frieren: Beyond Journey's End", 2023, 28, 10);
const bebop = show("Cowboy Bebop", 1998, 26);

/** "pack", a list of episodes, or undefined when the release is turned away. */
function read(series: AnimeSeries, season: number, title: string) {
  const parsed = parseAnimeRelease(title, series, season);
  return parsed && (parsed.seasonPack ? "pack" : parsed.episodeNumbers);
}

describe("parseAnimeRelease", () => {
  // The names Nyaa returned for this show, all of which churn used to drop.
  it.each([
    ["Rurouni Kenshin: Trust & Betrayal OVA R2J NTSC DVD", "pack", "480p"],
    ["[Exiled-Destiny] Rurouni Kenshin OVA Trust And Betrayal [Dual Audio]", "pack", undefined],
    [
      "[Yousei-raws] Rurouni Kenshin: Tsuioku Hen S01 [BDRip 960x720 x264 AC-3] | Trust & Betrayal (1999)",
      "pack",
      "720p",
    ],
    ["[AnimeClipse] Rurouni Kenshin: Trust & Betrayal OVA 1-4", "pack", undefined],
    [
      "[philosophy-raws]Rurouni Kenshin  - Tsuioku Hen/Samurai X: Trust & Betrayal][BDRIP][1080p 10bit][OVA 1-4+Director's Cut][three audio]",
      "pack",
      "1080p",
    ],
  ])("accepts %s", (title, expected, quality) => {
    expect(read(kenshin, 1, title)).toEqual(expected);
    expect(parseAnimeRelease(title, kenshin, 1)?.quality).toBe(quality);
  });

  it("leaves out the film cut, which Sonarr lists as a special", () => {
    expect(
      read(
        kenshin,
        1,
        "[Exiled-Destiny] Rurouni Kenshin OVA Trust And Betrayal Director's Cut (Movie) [Dual Audio]",
      ),
    ).toBeUndefined();
  });

  it("reads any of several names", () => {
    for (const title of [
      "[Ironclad] Sousou no Frieren  - S02 [BD.1080p.AV1] | Frieren: Beyond Journey's End (Multi-Audio)",
      "[H-Enc] 葬送的芙莉莲 第二季 / Sousou no Frieren 2nd Season S2 (BDRip 1080p HEVC FLAC) | Frieren: Beyond Journey's End S2",
      "[9volt] Sousou no Frieren  - S2 (WEB 1080p HEVC) | Frieren: Beyond Journey's End (2026) (Batch S02 S2)",
      "[Group] Frieren - Beyond Journey's End 2nd Season [1080p]",
    ]) {
      expect(read(frieren, 2, title), title).toBe("pack");
      expect(read(frieren, 1, title), title).toBeUndefined();
    }
  });

  it("turns running episode numbers into seasons", () => {
    const title = "[SubsPlease] Frieren - Beyond Journey's End - 30 (1080p) [ABCD1234].mkv";
    expect(read(frieren, 2, title)).toEqual([2]);
    expect(read(frieren, 1, title)).toBeUndefined();
    expect(read(frieren, 2, "[Group][Frieren: Beyond Journey's End][29-38][1080p]")).toBe("pack");

    const both = parseAnimeRelease("[G] Frieren: Beyond Journey's End 01-38 [BD]", frieren, 2);
    expect(both).toMatchObject({ seasonNumbers: [1, 2], seasonPack: true });
    // Ends halfway through season 2.
    expect(read(frieren, 2, "[G] Frieren: Beyond Journey's End 01-33 [BD]")).toBeUndefined();
  });

  it("counts within a season that is named", () => {
    expect(read(frieren, 2, "[G] Frieren: Beyond Journey's End S2 - 05v2 [1080p]")).toEqual([5]);
    expect(read(frieren, 2, "[G] Frieren: Beyond Journey's End S02E03-E04 [1080p]")).toEqual([3, 4]);
  });

  it("sees through the S01 an indexer adds to running numbers", () => {
    expect(read(frieren, 2, "[G] Frieren: Beyond Journey's End 29-38 S01 [1080p]")).toBe("pack");
  });

  it("does not guess a season when there are several", () => {
    expect(read(frieren, 1, "[G] Frieren: Beyond Journey's End [BD 1080p]")).toBeUndefined();
    expect(read(bebop, 1, "[G] Cowboy Bebop [BD 1080p]")).toBe("pack");
  });

  it("turns away sequels and spin-offs", () => {
    const dragonBall = show("Dragon Ball", 1986, 153);
    expect(read(dragonBall, 1, "[G] Dragon Ball - 005 [1080p]")).toEqual([5]);
    for (const title of [
      "[G] Dragon Ball Z - 005 [1080p]",
      "[G] Dragon Ball Super [BD 1080p]",
      "[G] Dragon Ball 2 [1080p]",
      "[G] Dragon Ball 2 - 05 [1080p]",
      "[G] Super Dragon Ball - 05 [1080p]",
    ]) {
      expect(read(dragonBall, 1, title), title).toBeUndefined();
    }
  });

  it("turns away films and a TV show's bonus OVA", () => {
    for (const title of [
      "[Exiled-Destiny] Cowboy Bebop (Movie) - Knockin On Heaven's Door [Dual Audio]",
      "[Polarwindz] Cowboy Bebop: The Movie  - Knockin' on Heaven's Door (2001) (IT BD 1080p AV1 Opus)",
      "[G] Cowboy Bebop OVA [1080p]",
      "[G] Cowboy Bebop OVA 1-2 [1080p]",
    ]) {
      expect(read(bebop, 1, title), title).toBeUndefined();
    }
  });

  it("tells a remake apart by its year, not by resolutions", () => {
    expect(read(bebop, 1, "Cowboy Bebop (1998-1999) 480i R1 NTSC DVD ISO")).toBe("pack");
    expect(read(bebop, 1, "[G] Cowboy Bebop (2021) [1080p]")).toBeUndefined();
    expect(read(bebop, 1, "[G] Cowboy Bebop [1920x1080]")).toBe("pack");
  });

  it("keeps titles with slashes and numbers whole", () => {
    expect(read(show("Fate/Zero", 2011, 25), 1, "[G] Fate/Zero - 03 [1080p]")).toEqual([3]);
    expect(read(show("Mob Psycho 100", 2016, 12), 1, "[G] Mob Psycho 100 - 03 [720p]")).toEqual([3]);
  });

  it("works without an episode list", () => {
    const bare = { ...bebop, episodes: [] };
    expect(read(bare, 1, "[G] Cowboy Bebop - 05 [1080p]")).toEqual([5]);
    expect(read({ ...frieren, episodes: [] }, 2, "[G] Frieren: Beyond Journey's End - 30")).toBeUndefined();
  });

  it("never applies to specials", () => {
    expect(read(bebop, 0, "[G] Cowboy Bebop - 01 [1080p]")).toBeUndefined();
  });
});

describe("anime markers", () => {
  it("needs the genre on the show and the category on the release", () => {
    expect(isAnimeSeries({ genres: ["Animation", "Anime"] })).toBe(true);
    expect(isAnimeSeries({ genres: ["Animation"] })).toBe(false);
    expect(isAnimeSeries({})).toBe(false);
    expect(isAnimeRelease([{ id: 5070 }, { id: 2020 }])).toBe(true);
    expect(isAnimeRelease([{ id: 5000 }])).toBe(false);
    expect(isAnimeRelease(undefined)).toBe(false);
  });
});
