import { describe, expect, it } from "vitest";

import { PLAYBACK_RANK, releasePlayback, releasePlaybackRank } from "../src/release-compat.js";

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
    "[Group] Anime - 01 [BDRIP][Hi10P FLAC][1440X1080]",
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

describe("release playback detail", () => {
  it.each([
    ["Movie.2001.1080p.WEB-DL.AV1.Opus-GROUP", "AV1"],
    ["Movie.2001.DVDRip.XviD-GROUP", "Xvid"],
    ["Movie.2001.HDTV.MPEG-2.AC3", "MPEG-2"],
    ["Movie.2001.1080p.BluRay.10bit.x264-GROUP", "10-bit H.264"],
    ["Movie.2001.2160p.BluRay.REMUX.DV.HDR.HEVC.TrueHD", "Dolby Vision"],
  ])("names the video codec that needs transcoding: %s", (title, codec) => {
    expect(releasePlayback(title)).toEqual({ rank: PLAYBACK_RANK.unlikely, codec });
  });

  it.each([
    ["Movie.2001.1080p.BluRay.DTS-HD.MA.5.1.x264-GROUP", "DTS"],
    ["Movie.2001.2160p.BluRay.TrueHD.Atmos.7.1.HEVC-GROUP", "TrueHD"],
  ])("names the audio that needs converting: %s", (title, audio) => {
    expect(releasePlayback(title)).toEqual({ rank: PLAYBACK_RANK.audioConversion, audio });
  });

  it("does not flag Dolby Vision profile 8, which plays directly", () => {
    expect(
      releasePlayback("GoodFellas.1990.2160p.REMUX.DoVi.Profile.8.x265.DTS-HD.MA-GRP").rank,
    ).toBe(PLAYBACK_RANK.audioConversion);
    expect(
      releasePlayback("GoodFellas.1990.2160p.REMUX.HDR10.DV.P8.MULTi.x265.AAC-GRP").rank,
    ).toBe(PLAYBACK_RANK.likely);
  });

  it("names audio that needs converting even when the codec is unnamed", () => {
    expect(releasePlayback("GoodFellas.1990.2160p.REMUX.DTS-HD.MA-GRP")).toEqual({
      rank: PLAYBACK_RANK.unknown,
      audio: "DTS",
    });
  });

  it("names the codec that plays directly", () => {
    expect(releasePlayback("Movie.2001.1080p.WEB-DL.H.264.AAC")).toEqual({
      rank: PLAYBACK_RANK.likely,
      codec: "H.264",
    });
    expect(releasePlayback("Movie.2001.2160p.WEB-DL.x265.AAC")).toEqual({
      rank: PLAYBACK_RANK.likely,
      codec: "HEVC",
    });
  });

  it("reports nothing extra when the name says nothing", () => {
    expect(releasePlayback("Up (2009) [2160p] [4K] [BluRay] [5 1] [YTS MX]")).toEqual({
      rank: PLAYBACK_RANK.unknown,
    });
    expect(releasePlayback(undefined)).toEqual({ rank: PLAYBACK_RANK.unknown });
  });
});
