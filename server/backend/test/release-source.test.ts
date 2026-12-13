import { describe, expect, it } from "vitest";

import { releaseSource } from "../src/release-source.js";

// Real names from a Prowlarr search for The Odyssey (2026).
const CASES: Array<[string, string, boolean]> = [
  ["The.Odyssey.2026.1080p.TELESYNC.HEVC.AAC2.0-SPLiCE", "telesync", true],
  ["The Odyssey 2026 1080p TELESYNC HEVC 10bit AAC2 0 SLH", "telesync", true],
  ["The Odyssey (2026) 1080P HQ HDTS x265 AAC2.0 MULTI HC-Sub -MAZE", "telesync", true],
  ["The Odyssey (2026) HQ HDTS - x264 - [Tel + Tam + Hin] - HQ Clean - 850MB mkv", "telesync", true],
  ["Movie 2026 HD TS x264", "telesync", true],
  ["Movie.2026.HDCAM.x264-GRP", "cam", true],
  ["Movie 2026 CAMRip 720p", "cam", true],
  ["Movie.2026.HDTC.x264", "telecine", true],
  ["Movie.2026.DVDSCR.x264", "screener", false],
  ["The Odyssey (2026) 720p BRRip x264 -YTS", "bluray", false],
  ["The Odyssey (2026) 1080p WEBRip 5.1 x264 -YTS", "webrip", false],
  ["The.Odyssey.2026.1080p.MA.WEB-DLRip.x264-ZoroSenpai_EniaHD", "webrip", false],
  ["The Odyssey 2026 1080p AMZN WEB DL DDP5 1 H 264 THEREINFORCE", "webdl", false],
  ["The Odyssey 2026 1080p AMZN WEB-DL DDP5 1 H 264-Kitsune", "webdl", false],
  ["The Odyssey 2026 4K HDR DV 2160p BDRemux Ita Eng Fre x265", "remux", false],
  ["The Odyssey 2026 2160p UHD Blu ray Remux HDR HEVC DTS HD MA 5 1-CiNEPHiLES", "remux", false],
  ["The Odyssey 2026 1080p USA Blu ray AVC DTS HD MA 5 1 TMT", "bluray", false],
  ["The Odyssey 2026 1080p BluRayRip Opus 5 1 x265-Lootera", "bluray", false],
  ["The Odyssey 2026 D BDRip 1080p seleZen", "bluray", false],
  ["Show.S01E01.720p.HDTV.x264-GRP", "tv", false],
  ["The Odyssey (2026) IMAX [1080p] [Dual Audio] [Org DD+] Hindi+Eng 6Ch}", "unknown", false],
];

describe("releaseSource", () => {
  it.each(CASES)("%s is %s", (title, source, cam) => {
    expect(releaseSource(title)).toEqual({ source, cam });
  });

  it("does not read DTS audio or a -YTS group as a telesync", () => {
    expect(releaseSource("Movie 2026 1080p BluRay DTS-HD MA 5.1 x264 -YTS").cam).toBe(false);
  });

  it("trusts the arr's parse over the title", () => {
    expect(releaseSource("Movie 2026 1080p", { source: "telesync" })).toEqual({
      source: "telesync",
      cam: true,
    });
    expect(releaseSource("Movie 2026 1080p BluRay", { source: "bluray", modifier: "remux" }).source).toBe(
      "remux",
    );
    expect(releaseSource("Show S01E01 1080p", { source: "webRip" }).source).toBe("webrip");
    expect(releaseSource("Show S01E01 1080p", { source: "television" }).source).toBe("tv");
  });

  it("falls back to the title when the arr does not know", () => {
    expect(releaseSource("Movie.2026.HDCAM", { source: "unknown" }).source).toBe("cam");
  });
});
