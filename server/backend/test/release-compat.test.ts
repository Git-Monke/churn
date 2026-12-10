import { describe, expect, it } from "vitest";

import { PLAYBACK_RANK, releasePlaybackRank } from "../src/release-compat.js";

describe("release playback rank", () => {
  it.each([
    "South.Park.S29E02.1080p.WEB.H264-CAKES",
    "south.park.s29e02.1080p.web.h264-cakes[EZTVx.to]",
    "Movie.2001.1080p.BluRay.x264-GROUP",
    "Movie 2001 1080p WEB-DL H.264 AAC",
    "Movie.2001.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-GROUP",
    "Movie.2001.1080p.BluRay.10bit.x265-GROUP",
    "Show.S01E01.1080p.WEB.AVC.EAC3",
  ])("plays directly: %s", (title) => {
    expect(releasePlaybackRank(title)).toBe(PLAYBACK_RANK.likely);
  });

  it.each([
    "Movie.2001.1080p.BluRay.DTS-HD.MA.5.1.x264-GROUP",
    "Movie.2001.2160p.BluRay.TrueHD.Atmos.7.1.HEVC-GROUP",
    "Movie.2001.1080p.BluRay.DTS.x264-GROUP",
    "Movie.2001.2160p.BluRay.DTSX.HEVC-GROUP",
  ])("needs only an audio conversion: %s", (title) => {
    expect(releasePlaybackRank(title)).toBe(PLAYBACK_RANK.audioConversion);
  });

  it.each([
    "Movie.2001.1080p.WEB-DL.AV1.Opus-GROUP",
    "Movie.2001.DVDRip.XviD-GROUP",
    "Movie.2001.DivX.AC3",
    "Anime.S01E01.1080p.Hi10P.x264",
    "Movie.2001.1080p.BluRay.10bit.x264-GROUP",
    "Movie.2001.1080i.BluRay.REMUX.MPEG-2.DTS",
    "Movie.2001.1080p.BluRay.REMUX.VC-1.DTS-HD",
    "Movie.2001.2160p.UHD.BluRay.REMUX.DV.HDR.HEVC.TrueHD",
    "Movie.2001.2160p.BluRay.REMUX.Dolby.Vision.HEVC",
  ])("needs the video converted: %s", (title) => {
    expect(releasePlaybackRank(title)).toBe(PLAYBACK_RANK.unlikely);
  });

  it.each(["Movie.2001.1080p.WEB-DL", "Movie.2001.DVDRip", "Movie.2001.HDTV", "", undefined])(
    "is unknown when the codec is not named: %s",
    (title) => {
      expect(releasePlaybackRank(title)).toBe(PLAYBACK_RANK.unknown);
    },
  );

  it("does not read codec names out of longer words", () => {
    expect(releasePlaybackRank("Avcorp.Movie.1080p")).toBe(PLAYBACK_RANK.unknown);
    expect(releasePlaybackRank("Movie.DVDRip.x264")).toBe(PLAYBACK_RANK.likely);
    expect(releasePlaybackRank("Amidst.the.Trees.x264")).toBe(PLAYBACK_RANK.likely);
  });
});
