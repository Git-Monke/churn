import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it, vi, type Mock } from "vitest";

import { SESSION_COOKIE_NAME } from "../src/auth.js";
import { loadConfig } from "../src/config.js";
import {
  availablePlaybackQualities,
  buildJellyfinHlsUrl,
  buildJellyfinStreamUrl,
  canBrowserDirectPlay,
  canDirectPlay,
  mapPlaybackItem,
  playbackHlsPath,
  playbackReportBodies,
  playbackStreamPath,
  pickMediaSource,
  pickNextEpisode,
  resolveTracks,
  rewriteHlsPlaylist,
  tracksAllowDirectPlay,
} from "../src/playback.js";
import { parsePlaybackClient } from "../src/playback-clients.js";
import type { PlaybackQuality } from "../src/schemas/playback.js";
import type {
  JellyfinItem,
  JellyfinMediaSource,
  JellyfinMediaStream,
} from "../src/upstream/jellyfin.js";
import { buildServer } from "./support/build-server.js";

describe("playback URLs", () => {
  it("builds a same-origin stream path without a token", () => {
    expect(playbackStreamPath("item-1", "source-1", "session-1")).toBe(
      "/api/playback/items/item-1/stream?mediaSourceId=source-1&playSessionId=session-1",
    );
    expect(playbackStreamPath("item-1")).toBe(
      "/api/playback/items/item-1/stream",
    );
  });

  it("builds a same-origin HLS manifest path", () => {
    expect(playbackHlsPath("item-1", "source-1", "session-1")).toBe(
      "/api/playback/items/item-1/hls.m3u8?mediaSourceId=source-1&playSessionId=session-1",
    );
    expect(
      playbackHlsPath(
        "item-1",
        "source-1",
        "session-1",
        "max",
        {},
        "mp4-hvc1-main10,hls-vp9-10",
      ),
    ).toBe(
      "/api/playback/items/item-1/hls.m3u8?mediaSourceId=source-1&playSessionId=session-1&direct=mp4-hvc1-main10%2Chls-vp9-10",
    );
  });

  it("builds the upstream static stream URL", () => {
    const url = buildJellyfinStreamUrl(
      "https://media.example.test/jellyfin",
      "item-1",
      "source-1",
      "session-1",
    );
    expect(url).toContain(
      "https://media.example.test/jellyfin/Videos/item-1/stream?",
    );
    expect(url).toContain("static=true");
    expect(url).toContain("mediaSourceId=source-1");
    expect(url).toContain("playSessionId=session-1");
    expect(url).not.toContain("api_key");
  });

  it("builds a transcoding HLS URL with the source dimensions", () => {
    const url = buildJellyfinHlsUrl(
      "https://media.example.test/jellyfin",
      "item-1",
      {
        Id: "source-1",
        Bitrate: 8_785_944,
        MediaStreams: [
          { Type: "Video", Codec: "hevc", Height: 822 },
          { Type: "Audio", Codec: "ac3", Channels: 6 },
        ],
      },
      "session-1",
    );
    expect(url).toContain(
      "https://media.example.test/jellyfin/Videos/item-1/master.m3u8?",
    );
    expect(url).toContain("VideoCodec=h264");
    // Without these Jellyfin passes 10-bit H.264 through unconverted.
    const params = new URL(url).searchParams;
    expect(params.get("h264-profile")?.split(",")[0]).toBe("high");
    expect(params.get("h264-profile")).not.toContain("high10");
    expect(params.get("h264-videobitdepth")).toBe("8");
    expect(url).toContain("AudioCodec=aac");
    expect(url).toContain("MaxHeight=822");
    expect(url).toContain("VideoBitrate=8785944");
    expect(url).toContain("MediaSourceId=source-1");
    expect(url).toContain("PlaySessionId=session-1");
    expect(url).not.toContain("api_key");
  });
});

describe("HLS video copy", () => {
  const hlsParams = (
    source: JellyfinMediaSource,
    {
      quality = "max",
      tracks = {},
      formats = [],
    }: {
      quality?: PlaybackQuality;
      tracks?: { audio?: number; subtitle?: number };
      formats?: string[];
    } = {},
  ): URLSearchParams =>
    new URL(
      buildJellyfinHlsUrl(
        "https://media.example.test/jellyfin",
        "item-1",
        source,
        "session-1",
        quality,
        tracks,
        new Set(formats),
      ),
    ).searchParams;

  const sourceWith = (
    video: JellyfinMediaStream,
    audio: JellyfinMediaStream = { Type: "Audio", Codec: "eac3", Channels: 6 },
  ): JellyfinMediaSource => ({
    Id: "source-1",
    Bitrate: 15_000_000,
    MediaStreams: [video, audio],
  });

  it("copies HEVC Main 10 into fMP4 while encoding AAC audio", () => {
    const arrival = sourceWith({
      Type: "Video",
      Codec: "hevc",
      Profile: "Main 10",
      Width: 1920,
      Height: 1080,
    });
    const baseline = hlsParams(arrival);
    for (const format of ["mp4-hvc1-main10", "mp4-hev1-main10"]) {
      const params = hlsParams(arrival, { formats: [format] });
      expect(params.get("VideoCodec")).toBe("h264,hevc");
      expect(params.get("SegmentContainer")).toBe("mp4");
      expect(params.get("AudioCodec")).toBe("aac");
      expect(params.get("h264-profile")?.split(",")[0]).toBe("high");
      expect(params.get("h264-videobitdepth")).toBe("8");
      expect(params.get("AudioBitrate")).toBe("192000");
      expect(params.get("MaxAudioChannels")).toBe("2");
      expect(params.get("MaxHeight")).toBe(baseline.get("MaxHeight"));
      expect(params.get("VideoBitrate")).toBe(baseline.get("VideoBitrate"));
    }
  });

  it("copies VP9 only with a matching bit-depth decoder", () => {
    const vp9 = sourceWith({
      Type: "Video",
      Codec: "vp9",
      Profile: "Profile 0",
      BitDepth: 8,
      Height: 1080,
    });
    const eightBit = hlsParams(vp9, { formats: ["hls-vp9-8"] });
    expect(eightBit.get("VideoCodec")).toBe("h264,vp9");
    expect(eightBit.get("SegmentContainer")).toBe("mp4");

    const tenBit = sourceWith({
      Type: "Video",
      Codec: "vp9",
      Profile: "Profile 2",
      BitDepth: 10,
      Height: 1080,
    });
    const copied = hlsParams(tenBit, { formats: ["hls-vp9-10"] });
    expect(copied.get("VideoCodec")).toBe("h264,vp9");
    expect(copied.get("SegmentContainer")).toBe("mp4");
    const wrongDepth = hlsParams(tenBit, { formats: ["hls-vp9-8"] });
    expect(wrongDepth.get("VideoCodec")).toBe("h264");
    expect(wrongDepth.get("SegmentContainer")).toBe("ts");
  });

  it("copies AV1 only with a matching bit-depth decoder", () => {
    for (const bitDepth of [8, 10]) {
      const av1 = sourceWith({
        Type: "Video",
        Codec: "av1",
        Profile: "Main",
        BitDepth: bitDepth,
        Height: 1080,
      });
      const copied = hlsParams(av1, { formats: [`hls-av1-${bitDepth}`] });
      expect(copied.get("VideoCodec")).toBe("h264,av1");
      expect(copied.get("SegmentContainer")).toBe("mp4");
      const wrongDepth = hlsParams(av1, {
        formats: [`hls-av1-${bitDepth === 8 ? 10 : 8}`],
      });
      expect(wrongDepth.get("VideoCodec")).toBe("h264");
      expect(wrongDepth.get("SegmentContainer")).toBe("ts");
    }
  });

  it("keeps H.264/TS for every stream that must be re-encoded", () => {
    const cases: Array<{ source: JellyfinMediaSource; formats?: string[]; options?: { quality?: PlaybackQuality; tracks?: { subtitle?: number } } }> = [
      {
        source: sourceWith({ Type: "Video", Codec: "hevc", Profile: "Main 10" }),
      },
      {
        source: sourceWith({ Type: "Video", Codec: "hevc", Profile: "Main 10" }),
        formats: ["mkv-hevc-main10"],
      },
      {
        source: sourceWith({ Type: "Video", Codec: "hevc", Profile: "Main 10" }),
        formats: ["mp4-hvc1-main10"],
        options: { quality: "medium" },
      },
      {
        source: sourceWith({ Type: "Video", Codec: "hevc", Profile: "Main 10" }),
        formats: ["mp4-hvc1-main10"],
        options: { tracks: { subtitle: 2 } },
      },
      {
        source: sourceWith({
          Type: "Video",
          Codec: "hevc",
          Profile: "Main 10",
          VideoRangeType: "DOVI",
        }),
        formats: ["mp4-hvc1-main10"],
      },
      {
        source: sourceWith({ Type: "Video", Codec: "hevc", Profile: "Main 12" }),
        formats: ["mp4-hvc1-main10"],
      },
      {
        source: sourceWith({ Type: "Video", Codec: "h264", Profile: "High" }),
        formats: ["mp4-hvc1-main10", "hls-vp9-8", "hls-av1-8"],
      },
      {
        source: sourceWith({ Type: "Video", Codec: "vp9", Profile: "Profile 1", BitDepth: 8 }),
        formats: ["hls-vp9-8"],
      },
      {
        source: sourceWith({ Type: "Video", Codec: "vp9", Profile: "Profile 0", BitDepth: 12 }),
        formats: ["hls-vp9-10"],
      },
      {
        source: sourceWith({ Type: "Video", Codec: "av1", Profile: "High", BitDepth: 8 }),
        formats: ["hls-av1-8"],
      },
      {
        source: sourceWith({ Type: "Video", Codec: "av1", Profile: "Main", BitDepth: 12 }),
        formats: ["hls-av1-10"],
      },
      {
        source: sourceWith({ Type: "Video", Codec: "vp9", Profile: "Profile 0", BitDepth: 8 }),
        formats: ["hls-vp9-10"],
      },
      {
        source: sourceWith({ Type: "Video", Codec: "av1", Profile: "Main", BitDepth: 8 }),
        formats: ["hls-av1-10"],
      },
      {
        source: {
          Id: "source-1",
          MediaStreams: [
            { Type: "Video", Codec: "hevc", Profile: "Main 10" },
            { Type: "Video", Codec: "vp9", Profile: "Profile 0", BitDepth: 8 },
          ],
        },
        formats: ["mp4-hvc1-main10", "hls-vp9-8"],
      },
    ];

    for (const { source, formats = [], options = {} } of cases) {
      const params = hlsParams(source, { ...options, formats });
      expect(params.get("VideoCodec"), JSON.stringify(source)).toBe("h264");
      expect(params.get("SegmentContainer"), JSON.stringify(source)).toBe("ts");
    }
  });
});

describe("rewriteHlsPlaylist", () => {
  const itemId = "item-1";
  const jellyfinBaseUrl = "http://jellyfin.test:8096";
  const upstreamUrl =
    `${jellyfinBaseUrl}/Videos/item-1/master.m3u8?MediaSourceId=source-1&PlaySessionId=session-1`;

  it("rewrites master playlist variants at the asset proxy", () => {
    const playlist =
      "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n" +
      "main.m3u8?MediaSourceId=source-1&PlaySessionId=session-1&api_key=secret\n";
    expect(
      rewriteHlsPlaylist(playlist, itemId, upstreamUrl, jellyfinBaseUrl),
    ).toBe(
      "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n" +
        "/api/playback/items/item-1/jellyfin/main.m3u8?MediaSourceId=source-1&PlaySessionId=session-1\n",
    );
  });

  it("rewrites URI attributes in playlist tags", () => {
    expect(
      rewriteHlsPlaylist(
        '#EXT-X-MEDIA:TYPE=SUBTITLES,NAME="English",URI="Subtitles/2/Stream.vtt?api_key=secret"',
        itemId,
        upstreamUrl,
        jellyfinBaseUrl,
      ),
    ).toBe(
      '#EXT-X-MEDIA:TYPE=SUBTITLES,NAME="English",URI="/api/playback/items/item-1/jellyfin/Subtitles/2/Stream.vtt"',
    );
  });

  it("strips Jellyfin's token whatever its parameter is called", () => {
    // Jellyfin writes subtitle renditions as ApiKey=..., not api_key=...
    const rewritten = rewriteHlsPlaylist(
      [
        '#EXT-X-MEDIA:TYPE=SUBTITLES,NAME="English",URI="/Videos/item-1/source-1/Subtitles/2/subtitles.m3u8?SegmentLength=30&ApiKey=secret"',
        "main.m3u8?MediaSourceId=source-1&API_KEY=secret&X-Emby-Token=secret",
      ].join("\n"),
      itemId,
      upstreamUrl,
      jellyfinBaseUrl,
    );
    expect(rewritten).not.toMatch(/secret/);
    expect(rewritten).toBe(
      [
        '#EXT-X-MEDIA:TYPE=SUBTITLES,NAME="English",URI="/api/playback/items/item-1/jellyfin/source-1/Subtitles/2/subtitles.m3u8?SegmentLength=30"',
        "/api/playback/items/item-1/jellyfin/main.m3u8?MediaSourceId=source-1",
      ].join("\n"),
    );
  });

  it("rewrites absolute Jellyfin URIs", () => {
    expect(
      rewriteHlsPlaylist(
        "http://jellyfin.test:8096/Videos/item-1/hls1/main/0.ts?PlaySessionId=session-1",
        itemId,
        upstreamUrl,
        jellyfinBaseUrl,
      ),
    ).toBe(
      "/api/playback/items/item-1/jellyfin/hls1/main/0.ts?PlaySessionId=session-1",
    );
  });

  it("leaves URIs outside the item's Videos path alone", () => {
    expect(
      rewriteHlsPlaylist(
        "https://cdn.example.test/x.ts",
        itemId,
        upstreamUrl,
        jellyfinBaseUrl,
      ),
    ).toBe("https://cdn.example.test/x.ts");
  });

  it("strips api_key from rewritten URIs", () => {
    expect(
      rewriteHlsPlaylist(
        "hls1/main/0.ts?PlaySessionId=session-1&api_key=secret\n",
        itemId,
        upstreamUrl,
        jellyfinBaseUrl,
      ),
    ).not.toContain("api_key");
  });
});

describe("browser direct play compatibility", () => {
  it("rejects MKV with HEVC video and AC3 audio", () => {
    expect(
      canBrowserDirectPlay({
        Id: "source-1",
        Container: "mkv",
        SupportsDirectPlay: true,
        MediaStreams: [
          { Type: "Video", Codec: "hevc" },
          { Type: "Audio", Codec: "ac3" },
        ],
      }),
    ).toBe(false);
  });

  const source = (
    Container: string,
    video: Record<string, string>,
    ...audio: string[]
  ) => ({
    Id: "source-1",
    Container,
    SupportsDirectPlay: true,
    MediaStreams: [
      { Type: "Video", ...video },
      ...audio.map((Codec) => ({ Type: "Audio", Codec })),
    ],
  });
  const hevc10 = { Codec: "hevc", Profile: "Main 10" };

  it.each([
    ["mp4-hvc1-main", source("mp4", { Codec: "hevc", Profile: "Main", CodecTag: "hvc1" }, "aac")],
    ["mp4-hev1-main10", source("mov,mp4,m4a", { ...hevc10, CodecTag: "hev1" }, "aac")],
    ["mkv-hevc-main10", source("mkv", hevc10, "aac")],
    ["mkv-h264", source("mkv", { Codec: "h264", Profile: "High" }, "aac")],
  ])("direct-plays %s only when the browser reports it", (format, file) => {
    expect(canBrowserDirectPlay(file)).toBe(false);
    expect(canBrowserDirectPlay(file, new Set(["something-else"]))).toBe(false);
    expect(canBrowserDirectPlay(file, new Set([format]))).toBe(true);
  });

  it.each([
    ["AC3 audio", source("mkv", hevc10, "ac3")],
    ["one unsupported audio track", source("mkv", hevc10, "aac", "eac3")],
    ["DTS audio", source("mkv", { Codec: "h264", Profile: "High" }, "dts")],
    ["10-bit H.264", source("mkv", { Codec: "h264", Profile: "High 10" }, "aac")],
    ["10-bit H.264 in MP4", source("mp4", { Codec: "h264", Profile: "High 10" }, "aac")],
    ["an unknown HEVC profile", source("mkv", { Codec: "hevc", Profile: "Rext" }, "aac")],
    ["an unknown MP4 tag", source("mp4", hevc10, "aac")],
    ["Dolby Vision only", source("mkv", { ...hevc10, VideoRangeType: "DOVI" }, "aac")],
    ["another container", source("avi", hevc10, "aac")],
  ])("converts %s whatever the browser reports", (_name, file) => {
    const everything = new Set([
      "mp4-hvc1-main", "mp4-hvc1-main10", "mp4-hev1-main", "mp4-hev1-main10",
      "mkv-h264", "mkv-hevc-main", "mkv-hevc-main10",
    ]);
    expect(canBrowserDirectPlay(file, everything)).toBe(false);
  });

  it("accepts MP4 with H.264 and AAC", () => {
    expect(
      canBrowserDirectPlay({
        Id: "source-1",
        Container: "mp4",
        SupportsDirectPlay: true,
        MediaStreams: [
          { Type: "Video", Codec: "h264" },
          { Type: "Audio", Codec: "aac" },
        ],
      }),
    ).toBe(true);
  });

  it("trusts direct play when streams are omitted", () => {
    expect(
      canBrowserDirectPlay({ SupportsDirectPlay: true }),
    ).toBe(true);
    expect(
      canBrowserDirectPlay({ SupportsDirectPlay: false }),
    ).toBe(false);
  });
});

describe("playback media sources", () => {
  it("picks the first source with an id and reports direct play", () => {
    expect(
      pickMediaSource({
        PlaySessionId: "session-1",
        MediaSources: [
          { Id: "source-1", SupportsDirectPlay: true },
          { Id: "source-2", SupportsDirectPlay: false },
        ],
      }),
    ).toMatchObject({
      playSessionId: "session-1",
      directPlay: true,
      source: { Id: "source-1" },
    });
  });

  it("falls back to a source without an id and marks directPlay false", () => {
    expect(
      pickMediaSource({ MediaSources: [{ SupportsDirectPlay: false }] }),
    ).toMatchObject({ directPlay: false });
  });
});

describe("playback item mapping", () => {
  const item: JellyfinItem = {
    Id: "item-1",
    Name: "Pilot",
    Type: "Episode",
    SeriesName: "Example Show",
    SeriesId: "series-1",
    ParentIndexNumber: 1,
    IndexNumber: 2,
    ProductionYear: 2020,
    OfficialRating: "TV-PG",
    PremiereDate: "2009-04-16T00:00:00.0000000Z",
    Overview: "An episode.",
    RunTimeTicks: 30_000_000_000,
    ImageTags: { Primary: "tag-1" },
    UserData: { PlaybackPositionTicks: 12_000_000, Played: false },
  };

  it("maps resume state, episode metadata and image proxy URL", () => {
    expect(
      mapPlaybackItem(
        item,
        { Id: "source-1", SupportsDirectPlay: true },
        "session-1",
        "/api/playback/items/item-1/stream",
      ),
    ).toMatchObject({
      id: "item-1",
      type: "Episode",
      name: "Pilot",
      seriesName: "Example Show",
      seriesId: "series-1",
      seasonNumber: 1,
      episodeNumber: 2,
      year: 2020,
      officialRating: "TV-PG",
      premiereDate: "2009-04-16T00:00:00.0000000Z",
      overview: "An episode.",
      runtimeTicks: 30_000_000_000,
      positionTicks: 12_000_000,
      played: false,
      imageUrl: "/api/library/images/item-1?tag=tag-1",
      streamUrl: "/api/playback/items/item-1/stream",
      playSessionId: "session-1",
      mediaSourceId: "source-1",
      directPlay: true,
    });
  });

  it("drops unsupported or incomplete items", () => {
    expect(mapPlaybackItem({ Id: "x", Name: "Song", Type: "Audio" }, undefined, undefined, "/x")).toBeNull();
    expect(mapPlaybackItem({ Name: "No id", Type: "Movie" }, undefined, undefined, "/x")).toBeNull();
  });

  it("lists text subtitle tracks and marks image ones for burn-in", () => {
    const playback = mapPlaybackItem(
      item,
      {
        Id: "source-1",
        MediaStreams: [
          { Type: "Video", Index: 0, Codec: "h264" },
          { Type: "Audio", Index: 1, Codec: "eac3" },
          {
            Type: "Subtitle",
            Index: 2,
            Codec: "subrip",
            Title: "English [Forced]",
            Language: "eng",
          },
          {
            Type: "Subtitle",
            Index: 3,
            Codec: "PGSSUB",
            Language: "eng",
            DisplayTitle: "English - Forced - PGSSUB",
            IsForced: true,
          },
          { Type: "Subtitle", Index: 5, Codec: "unknown" },
          { Type: "Subtitle", Index: 4, Codec: "ass", Language: "jpn" },
        ],
      },
      "session-1",
      "/api/playback/items/item-1/stream",
      true,
    );

    expect(playback?.subtitles).toEqual([
      {
        index: 2,
        label: "English [Forced]",
        title: "English [Forced]",
        language: "eng",
        forced: false,
        burnIn: false,
        url: "/api/playback/items/item-1/subtitles/2?mediaSourceId=source-1",
      },
      {
        index: 3,
        label: "English - Forced - PGSSUB",
        language: "eng",
        forced: true,
        burnIn: true,
      },
      {
        index: 4,
        label: "jpn",
        language: "jpn",
        forced: false,
        burnIn: false,
        url: "/api/playback/items/item-1/subtitles/4?mediaSourceId=source-1",
      },
    ]);
  });
});

describe("track selection", () => {
  const source = {
    Id: "source-1",
    MediaStreams: [
      { Type: "Video", Index: 0, Codec: "h264", Height: 1080 },
      { Type: "Audio", Index: 1, Codec: "aac", Language: "eng" },
      { Type: "Audio", Index: 2, Codec: "flac", Language: "jpn", Channels: 6, IsDefault: true },
      { Type: "Subtitle", Index: 3, Codec: "ass" },
      { Type: "Subtitle", Index: 4, Codec: "PGSSUB" },
    ],
  };

  it("uses the requested audio, then the default, then the first", () => {
    expect(resolveTracks(source)).toEqual({ audio: 2 });
    expect(resolveTracks(source, { audio: 1, subtitle: 4 })).toEqual({ audio: 1, subtitle: 4 });
    expect(
      resolveTracks({ MediaStreams: [{ Type: "Audio", Index: 1 }, { Type: "Audio", Index: 2 }] }),
    ).toEqual({ audio: 1 });
    expect(resolveTracks(undefined)).toEqual({});
  });

  it("rejects indexes that are not such a track", () => {
    for (const requested of [{ audio: 4 }, { audio: 9 }, { subtitle: 2 }, { subtitle: 3 }]) {
      expect(() => resolveTracks(source, requested)).toThrow(/no such/);
    }
  });

  it("only direct-plays the first audio track without burned subtitles", () => {
    expect(tracksAllowDirectPlay(source, { audio: 1 })).toBe(true);
    expect(tracksAllowDirectPlay(source, { audio: 2 })).toBe(false);
    expect(tracksAllowDirectPlay(source, { audio: 1, subtitle: 4 })).toBe(false);
    expect(tracksAllowDirectPlay({ MediaStreams: [{ Type: "Video", Index: 0 }] }, {})).toBe(true);
  });

  it("names the tracks in the Jellyfin URL", () => {
    const params = (tracks: { audio?: number; subtitle?: number }) =>
      new URL(buildJellyfinHlsUrl("http://jellyfin", "item-1", source, "s", "max", tracks))
        .searchParams;
    const burned = params({ audio: 2, subtitle: 4 });
    expect(burned.get("AudioStreamIndex")).toBe("2");
    expect(burned.get("SubtitleStreamIndex")).toBe("4");
    expect(burned.get("SubtitleMethod")).toBe("Encode");
    expect(params({ audio: 1 }).has("SubtitleStreamIndex")).toBe(false);
    expect(params({ audio: 1 }).has("SubtitleMethod")).toBe(false);
  });
});

describe("playback report payloads", () => {
  it("builds PascalCase start, progress and stop payloads", () => {
    const bodies = playbackReportBodies("item-1", {
      positionTicks: 500,
      playSessionId: "session-1",
      mediaSourceId: "source-1",
      isPaused: true,
    });

    expect(bodies.start).toEqual({
      ItemId: "item-1",
      MediaSourceId: "source-1",
      PlaySessionId: "session-1",
      PositionTicks: 500,
      CanSeek: true,
      IsMuted: false,
      PlayMethod: "DirectPlay",
      IsPaused: true,
    });
    expect(bodies.progress.IsPaused).toBe(true);
    expect(bodies.stop).toEqual({
      ItemId: "item-1",
      MediaSourceId: "source-1",
      PlaySessionId: "session-1",
      PositionTicks: 500,
      Failed: false,
    });
  });
});

describe("next episode resolution", () => {
  function episode(
    id: string,
    season: number,
    number: number,
    overrides: Partial<JellyfinItem> = {},
  ): JellyfinItem {
    return {
      Id: id,
      Name: `Episode ${id}`,
      Type: "Episode",
      ParentIndexNumber: season,
      IndexNumber: number,
      ...overrides,
    };
  }

  it("finds the next episode in the same season", () => {
    const episodes = [
      episode("e3", 1, 3),
      episode("e1", 1, 1),
      episode("e2", 1, 2),
    ];
    expect(pickNextEpisode(episodes, { seasonNumber: 1, episodeNumber: 2 })).toEqual({
      id: "e3",
      name: "Episode e3",
      seasonNumber: 1,
      episodeNumber: 3,
    });
  });

  it("rolls into the next season and stops at the series finale", () => {
    const episodes = [episode("s1e2", 1, 2), episode("s2e1", 2, 1)];
    expect(pickNextEpisode(episodes, { seasonNumber: 1, episodeNumber: 2 })).toMatchObject({
      id: "s2e1",
      seasonNumber: 2,
      episodeNumber: 1,
    });
    expect(
      pickNextEpisode(episodes, { seasonNumber: 2, episodeNumber: 1 }),
    ).toBeUndefined();
  });

  it("keeps specials in season 0 and keeps them out of season 1", () => {
    const episodes = [episode("s0e1", 0, 1), episode("s0e2", 0, 2), episode("s1e1", 1, 1)];
    expect(pickNextEpisode(episodes, { seasonNumber: 0, episodeNumber: 1 })).toMatchObject({
      id: "s0e2",
    });
    expect(
      pickNextEpisode(episodes, { seasonNumber: 0, episodeNumber: 2 }),
    ).toBeUndefined();
    expect(
      pickNextEpisode(episodes, { seasonNumber: 1, episodeNumber: 1 }),
    ).toBeUndefined();
  });

  it("ignores duplicates, malformed rows and missing current indices", () => {
    const episodes = [
      episode("e1", 1, 1),
      episode("e1-duplicate", 1, 1),
      episode("e2", 1, 2),
      { Id: "bad", Name: "No indices", Type: "Episode" },
      { Id: "movie", Name: "Film", Type: "Movie" },
      episode("missing-name", 1, 3, { Name: undefined }),
    ];
    expect(pickNextEpisode(episodes, { seasonNumber: 1, episodeNumber: 1 })).toMatchObject({
      id: "e2",
    });
    expect(pickNextEpisode(episodes, { seasonNumber: 1 })).toBeUndefined();
  });
});

describe("playback quality presets", () => {
  const hdSource = {
    Id: "source-1",
    Bitrate: 15_000_000,
    MediaStreams: [
      { Type: "Video", Codec: "hevc", Height: 1080 },
      { Type: "Audio", Codec: "ac3", Channels: 6 },
    ],
  };

  it("caps bitrate and resolution for each tier", () => {
    const medium = buildJellyfinHlsUrl(
      "https://media.example.test/jellyfin",
      "item-1",
      hdSource,
      "session-1",
      "medium",
    );
    expect(medium).toContain("MaxHeight=720");
    expect(medium).toContain("VideoBitrate=5000000");

    const low = buildJellyfinHlsUrl(
      "https://media.example.test/jellyfin",
      "item-1",
      hdSource,
      "session-1",
      "low",
    );
    expect(low).toContain("MaxHeight=480");
    expect(low).toContain("VideoBitrate=2000000");
  });

  it("never encodes above the source", () => {
    const url = buildJellyfinHlsUrl(
      "https://media.example.test/jellyfin",
      "item-1",
      {
        Bitrate: 1_500_000,
        MediaStreams: [{ Type: "Video", Codec: "h264", Height: 576 }],
      },
      undefined,
      "low",
    );
    expect(url).toContain("MaxHeight=480");
    expect(url).toContain("VideoBitrate=1500000");
  });

  it("keeps the source resolution and bitrate for max", () => {
    const url = buildJellyfinHlsUrl(
      "https://media.example.test/jellyfin",
      "item-1",
      {
        Bitrate: 30_000_000,
        MediaStreams: [{ Type: "Video", Codec: "hevc", Height: 2160 }],
      },
      undefined,
      "max",
    );
    expect(url).toContain("MaxHeight=2160");
    expect(url).toContain("VideoBitrate=20000000");
  });

  it("offers every tier below a large source", () => {
    expect(availablePlaybackQualities(hdSource)).toEqual([
      { id: "max", label: "Max", detail: "Original quality" },
      { id: "high", label: "High", detail: "1080p · 10 Mbps" },
      { id: "medium", label: "Medium", detail: "720p · 5 Mbps" },
      { id: "low", label: "Low", detail: "480p · 2 Mbps" },
    ]);
  });

  it("hides tiers the source is already below", () => {
    const mkvSource = {
      Bitrate: 8_785_944,
      MediaStreams: [{ Type: "Video", Codec: "hevc", Height: 822 }],
    };
    expect(availablePlaybackQualities(mkvSource).map((option) => option.id)).toEqual([
      "max",
      "medium",
      "low",
    ]);

    const lightSource = {
      Bitrate: 3_000_000,
      MediaStreams: [{ Type: "Video", Codec: "h264", Height: 720 }],
    };
    expect(availablePlaybackQualities(lightSource).map((option) => option.id)).toEqual([
      "max",
      "low",
    ]);

    const tinySource = {
      Bitrate: 1_000_000,
      MediaStreams: [{ Type: "Video", Codec: "h264", Height: 480 }],
    };
    expect(availablePlaybackQualities(tinySource).map((option) => option.id)).toEqual([
      "max",
    ]);
    expect(availablePlaybackQualities(undefined).map((option) => option.id)).toEqual([
      "max",
      "medium",
      "low",
    ]);
  });

  it("adds the quality to the same-origin HLS path only when transcoding", () => {
    expect(playbackHlsPath("item-1", "source-1", "session-1", "medium")).toBe(
      "/api/playback/items/item-1/hls.m3u8?mediaSourceId=source-1&playSessionId=session-1&quality=medium",
    );
    expect(playbackHlsPath("item-1", "source-1", "session-1", "max")).toBe(
      "/api/playback/items/item-1/hls.m3u8?mediaSourceId=source-1&playSessionId=session-1",
    );
  });

  it("exposes the applied quality and the selectable presets", () => {
    const mapped = mapPlaybackItem(
      { Id: "item-1", Name: "Film", Type: "Movie" },
      hdSource,
      "session-1",
      "/api/playback/items/item-1/hls.m3u8?quality=low",
      false,
      "low",
    );
    expect(mapped).toMatchObject({
      quality: "low",
      playbackMethod: "hls",
      directPlay: false,
    });
    expect(mapped?.qualities).toHaveLength(4);
  });
});

describe("playback report play method", () => {
  it("reports HLS sessions as transcodes", () => {
    expect(
      playbackReportBodies("item-1", {
        playbackMethod: "hls",
        playSessionId: "session-1",
      }).start.PlayMethod,
    ).toBe("Transcode");
    expect(playbackReportBodies("item-1", {}).start.PlayMethod).toBe("DirectPlay");
  });
});

describe("playback client profiles", () => {
  const mkvHevc = {
    Id: "source-1",
    Container: "mkv",
    Bitrate: 62_000_000,
    SupportsDirectPlay: true,
    MediaStreams: [
      { Type: "Video", Codec: "hevc", Height: 2160 },
      { Type: "Audio", Codec: "eac3", Channels: 6 },
    ],
  };
  const mp4Hevc = { ...mkvHevc, Container: "mp4" };

  it("lets Apple TV play MP4 with HEVC and E-AC-3 directly, but not MKV or DTS", () => {
    expect(canDirectPlay(mp4Hevc, "tvos")).toBe(true);
    expect(canDirectPlay(mkvHevc, "tvos")).toBe(false);
    expect(
      canDirectPlay(
        { ...mp4Hevc, MediaStreams: [mp4Hevc.MediaStreams[0]!, { Type: "Audio", Codec: "dts", Channels: 6 }] },
        "tvos",
      ),
    ).toBe(false);
    // A browser can't play the same MP4: HEVC and E-AC-3 aren't in the web profile.
    expect(canDirectPlay(mp4Hevc, "web")).toBe(false);
    expect(canBrowserDirectPlay(mp4Hevc)).toBe(false);
  });

  it("doesn't direct-play hev1-tagged HEVC MP4 on Apple clients, which AVPlayer can't decode", () => {
    const hev1Mp4 = {
      ...mp4Hevc,
      MediaStreams: [
        { Type: "Video", Codec: "hevc", CodecTag: "hev1", Profile: "Main 10" },
        { Type: "Audio", Codec: "aac", Channels: 6 },
      ],
    };
    expect(canDirectPlay(hev1Mp4, "tvos")).toBe(false);
    const hvc1Mp4 = {
      ...hev1Mp4,
      MediaStreams: [
        { Type: "Video", Codec: "hevc", CodecTag: "hvc1", Profile: "Main 10" },
        { Type: "Audio", Codec: "aac", Channels: 6 },
      ],
    };
    expect(canDirectPlay(hvc1Mp4, "tvos")).toBe(true);
  });

  it("repackages an MKV for Apple TV without re-encoding it, with subtitles in the playlist", () => {
    const url = new URL(
      buildJellyfinHlsUrl("https://media.test", "item-1", mkvHevc, "session-1", "max", {}, undefined, "tvos"),
    );
    const params = url.searchParams;
    expect(params.get("VideoCodec")).toBe("hevc,h264");
    expect(params.get("AudioCodec")).toBe("eac3,ac3,aac");
    expect(params.get("MaxAudioChannels")).toBe("6");
    expect(params.get("SegmentContainer")).toBe("mp4");
    expect(params.get("AllowVideoStreamCopy")).toBe("true");
    expect(params.get("AllowAudioStreamCopy")).toBe("true");
    expect(params.get("EnableSubtitlesInManifest")).toBe("true");
    expect(params.get("SubtitleMethod")).toBe("Hls");
    // No caps that would force a 4K remux to be re-encoded.
    expect(params.get("VideoBitrate")).toBe("62000000");
    expect(params.has("MaxHeight")).toBe(false);
  });

  it("re-encodes for Apple TV only when a lower quality is chosen", () => {
    const params = new URL(
      buildJellyfinHlsUrl("https://media.test", "item-1", mkvHevc, "session-1", "high", {}, undefined, "tvos"),
    ).searchParams;
    expect(params.get("VideoCodec")).toBe("h264");
    expect(params.has("AllowVideoStreamCopy")).toBe(false);
    expect(params.get("MaxHeight")).toBe("1080");
    expect(params.get("VideoBitrate")).toBe("10000000");
    expect(params.get("SegmentContainer")).toBe("mp4");
  });

  it("can leave subtitle renditions out of an Apple TV manifest for downloads", () => {
    const params = new URL(
      buildJellyfinHlsUrl("https://media.test", "item-1", mkvHevc, "session-1", "medium", {}, undefined, "tvos", false),
    ).searchParams;
    expect(params.has("EnableSubtitlesInManifest")).toBe(false);
    expect(params.has("SubtitleMethod")).toBe(false);
  });

  it("keeps the browser's transcode as it was", () => {
    const params = new URL(
      buildJellyfinHlsUrl("https://media.test", "item-1", mkvHevc, "session-1"),
    ).searchParams;
    expect(params.get("VideoCodec")).toBe("h264");
    expect(params.get("AudioCodec")).toBe("aac");
    expect(params.get("MaxAudioChannels")).toBe("2");
    expect(params.get("SegmentContainer")).toBe("ts");
    expect(params.has("AllowVideoStreamCopy")).toBe(false);
    expect(params.has("EnableSubtitlesInManifest")).toBe(false);
  });

  it("names the client in the HLS path, and refuses unknown clients", () => {
    expect(playbackHlsPath("item-1", "source-1", "session-1", "max", {}, undefined, "tvos")).toBe(
      "/api/playback/items/item-1/hls.m3u8?mediaSourceId=source-1&playSessionId=session-1&client=tvos",
    );
    expect(playbackHlsPath("item-1", "source-1", "session-1")).not.toContain("client=");
    expect(parsePlaybackClient(undefined)).toBe("web");
    expect(parsePlaybackClient("tvos")).toBe("tvos");
    expect(() => parsePlaybackClient("smart-fridge")).toThrow(/client must be one of/);
  });
});

describe("playback trickplay", () => {
  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  const info = (width: number) => ({
    Width: width,
    Height: Math.round((width * 9) / 16),
    TileWidth: 5,
    TileHeight: 4,
    ThumbnailCount: 100,
    Interval: 10_000,
  });

  const baseItem = {
    Id: "item-1",
    Name: "Example Movie",
    Type: "Movie",
    RunTimeTicks: 7_200_000_000,
  };

  const playbackInfo = {
    PlaySessionId: "session-1",
    MediaSources: [{ Id: "source-1", SupportsDirectPlay: true }],
  };

  async function withPlaybackServer<T>(
    item: Record<string, unknown>,
    tileResponse: (url: string) => Response | undefined,
    run: (
      get: (url: string) => Promise<LightMyRequestResponse>,
      fetchMock: Mock,
    ) => Promise<T>,
  ): Promise<T> {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/PlaybackInfo?")) {
        return jsonResponse(playbackInfo);
      }
      if (/\/Items\/item-1\?/.test(url)) {
        return jsonResponse(item);
      }
      const tile = tileResponse(url);
      if (tile) {
        return tile;
      }
      throw new Error(`unexpected URL ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const dir = mkdtempSync(path.join(tmpdir(), "churn-playback-"));
    const app = await buildServer(
      loadConfig({
        serverDir: dir,
        readDotEnv: false,
        detectLan: () => undefined,
        env: {
          CHURN_STATE_DIR: dir,
          JELLYFIN_URL: "http://jellyfin.test:8096",
        },
      }),
    );
    const session = app.sessionStore.create(
      { id: "user-1", name: "tester", isAdmin: false },
      "token",
      { kind: "direct", deviceId: "device" },
    );
    const headers = { cookie: `${SESSION_COOKIE_NAME}=${session.cookieValue}` };
    const get = (url: string): Promise<LightMyRequestResponse> =>
      app.inject({ method: "GET", url, headers });
    try {
      return await run(get, fetchMock);
    } finally {
      await app.close();
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("selects the smallest Trickplay width at least 320", async () => {
    const item = {
      ...baseItem,
      Trickplay: {
        "source-1": {
          "160": info(160),
          "320": info(320),
          "640": info(640),
        },
      },
    };
    await withPlaybackServer(
      item,
      () => undefined,
      async (get) => {
        const response = await get("/api/playback/items/item-1");
        expect(response.statusCode).toBe(200);
        expect(response.json().item.trickplay).toEqual({
          width: 320,
          height: 180,
          tileWidth: 5,
          tileHeight: 4,
          intervalMs: 10_000,
          thumbnailCount: 100,
        });
      },
    );
  });

  it("selects the largest Trickplay width below 320 and omits missing metadata", async () => {
    const narrow = {
      ...baseItem,
      Trickplay: { "source-1": { "160": info(160) } },
    };
    await withPlaybackServer(narrow, () => undefined, async (get) => {
      const response = await get("/api/playback/items/item-1");
      expect(response.statusCode).toBe(200);
      expect(response.json().item.trickplay).toMatchObject({ width: 160, height: 90 });
    });

    await withPlaybackServer(baseItem, () => undefined, async (get) => {
      const response = await get("/api/playback/items/item-1");
      expect(response.statusCode).toBe(200);
      expect(response.json().item).not.toHaveProperty("trickplay");
    });
  });

  it("proxies sprite sheets with private caching", async () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    await withPlaybackServer(
      baseItem,
      (url) => {
        if (
          url ===
          "http://jellyfin.test:8096/Videos/item-1/Trickplay/320/2.jpg?MediaSourceId=source-1"
        ) {
          return new Response(jpeg, { headers: { "content-type": "image/jpeg" } });
        }
        return undefined;
      },
      async (get, fetchMock) => {
        const response = await get(
          "/api/playback/items/item-1/trickplay/320/2?mediaSourceId=source-1",
        );
        expect(response.statusCode).toBe(200);
        expect(response.headers["content-type"]).toBe("image/jpeg");
        expect(response.headers["cache-control"]).toBe("private, max-age=3600");
        expect(response.rawPayload.equals(Buffer.from(jpeg))).toBe(true);
        expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain(
          "http://jellyfin.test:8096/Videos/item-1/Trickplay/320/2.jpg?MediaSourceId=source-1",
        );
      },
    );
  });

  it("rejects path traversal and malformed tile paths", async () => {
    await withPlaybackServer(baseItem, () => undefined, async (get, fetchMock) => {
      // The router normalises a `..` segment to a path that matches no route.
      for (const url of [
        "/api/playback/items/item-1/trickplay/%2e%2e/2?mediaSourceId=source-1",
        "/api/playback/items/item-1/trickplay/320/%2e%2e?mediaSourceId=source-1",
      ]) {
        const response = await get(url);
        expect(response.statusCode, url).toBe(404);
      }
      for (const url of [
        "/api/playback/items/item-1/trickplay/..%2F320/2",
        "/api/playback/items/item-1/trickplay/320x/2",
        "/api/playback/items/item-1/trickplay/3..0/2",
        "/api/playback/items/item-1/trickplay/320/abc",
        "/api/playback/items/item-1/trickplay/320/2..0",
      ]) {
        const response = await get(url);
        expect(response.statusCode, url).toBe(400);
        expect(response.json().error.code, url).toBe("invalid_request");
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
