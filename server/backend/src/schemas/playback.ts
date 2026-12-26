import { Type, type Static } from "typebox";

import { model, NonNegativeInteger, PlaybackIdParam, ref, stringEnum } from "./common.js";

export const PlaybackState = stringEnum(["ok", "unauthorized", "unreachable"]);
export type PlaybackState = Static<typeof PlaybackState>;

export const PlaybackQuality = stringEnum(["max", "high", "medium", "low"]);
export type PlaybackQuality = Static<typeof PlaybackQuality>;

export const PlaybackQualityOption = model(
  "PlaybackQualityOption",
  Type.Object({
    id: PlaybackQuality,
    label: Type.String(),
    detail: Type.String({ description: 'Pre-formatted caps, e.g. "720p · 5 Mbps".' }),
  }),
);
export type PlaybackQualityOption = Static<typeof PlaybackQualityOption>;

export const IntroDbSegment = model(
  "IntroDbSegment",
  Type.Object(
    { startSec: Type.Number(), endSec: Type.Number() },
    { description: "One intro/recap/outro range, in seconds from the start of the item." },
  ),
);
export type IntroDbSegment = Static<typeof IntroDbSegment>;

export const IntroDbSegments = model(
  "IntroDbSegments",
  Type.Object({
    intro: Type.Optional(ref(IntroDbSegment)),
    recap: Type.Optional(ref(IntroDbSegment)),
    outro: Type.Optional(ref(IntroDbSegment)),
    postCredits: Type.Optional(ref(IntroDbSegment)),
  }),
);
export type IntroDbSegments = Static<typeof IntroDbSegments>;

export const PlaybackNextEpisode = model(
  "PlaybackNextEpisode",
  Type.Object({
    id: Type.String(),
    name: Type.String(),
    seasonNumber: Type.Integer(),
    episodeNumber: Type.Integer(),
  }),
);
export type PlaybackNextEpisode = Static<typeof PlaybackNextEpisode>;

export const PlaybackAudioTrack = model(
  "PlaybackAudioTrack",
  Type.Object({
    index: Type.Integer({
      description: "Jellyfin stream index; stable per item, not across episodes.",
    }),
    label: Type.String({ description: 'Name to show, e.g. "Japanese - FLAC - 5.1 - Default".' }),
    title: Type.Optional(Type.String({ description: "Container track name, when tagged." })),
    language: Type.Optional(Type.String()),
    channels: Type.Optional(Type.Integer()),
    default: Type.Boolean({ description: "The file marks this track as its default." }),
  }),
);
export type PlaybackAudioTrack = Static<typeof PlaybackAudioTrack>;

export const PlaybackSubtitle = model(
  "PlaybackSubtitle",
  Type.Object({
    index: Type.Integer({
      description: "Jellyfin stream index; stable per item, not across episodes.",
    }),
    label: Type.String({ description: 'Name to show, e.g. "English - Default - PGSSUB".' }),
    title: Type.Optional(
      Type.String({ description: "Container track name such as `English [SDH]`, when tagged." }),
    ),
    language: Type.Optional(Type.String()),
    forced: Type.Boolean({ description: "Only covers signs and foreign dialogue." }),
    burnIn: Type.Boolean({
      description:
        "An image track browsers cannot draw. Request the item with `subtitle` set to its " +
        "index to get a stream with the subtitles in the picture.",
    }),
    url: Type.Optional(
      Type.String({
        description:
          "Same-origin WebVTT proxy; never contains the Jellyfin token. Absent for `burnIn` tracks.",
      }),
    ),
  }),
);
export type PlaybackSubtitle = Static<typeof PlaybackSubtitle>;

export const PlaybackTrickplay = model(
  "PlaybackTrickplay",
  Type.Object({
    width: Type.Integer({ minimum: 1 }),
    height: Type.Integer({ minimum: 1 }),
    tileWidth: Type.Integer({ minimum: 1 }),
    tileHeight: Type.Integer({ minimum: 1 }),
    intervalMs: Type.Integer({ minimum: 1 }),
    thumbnailCount: Type.Integer({ minimum: 1 }),
  }),
);
export type PlaybackTrickplay = Static<typeof PlaybackTrickplay>;

export const PlaybackItem = model(
  "PlaybackItem",
  Type.Object({
    id: Type.String(),
    type: stringEnum(["Movie", "Episode"]),
    name: Type.String(),
    seriesName: Type.Optional(Type.String()),
    seriesId: Type.Optional(Type.String()),
    seasonNumber: Type.Optional(Type.Integer()),
    episodeNumber: Type.Optional(Type.Integer()),
    year: Type.Optional(Type.Integer()),
    officialRating: Type.Optional(
      Type.String({ description: "Content rating such as `TV-PG`; movies only in practice." }),
    ),
    premiereDate: Type.Optional(
      Type.String({ description: "ISO air date for episodes (`2009-04-16T00:00:00.0000000Z`)." }),
    ),
    overview: Type.Optional(Type.String()),
    runtimeTicks: Type.Optional(Type.Integer()),
    positionTicks: Type.Optional(Type.Integer()),
    played: Type.Optional(Type.Boolean()),
    imageUrl: Type.Optional(Type.String()),
    streamUrl: Type.String({
      description: "Same-origin stream or HLS playlist; never contains the Jellyfin token.",
    }),
    downloadUrl: Type.String({
      description: "Same-origin download of the original file; never contains the token.",
    }),
    playSessionId: Type.Optional(Type.String()),
    mediaSourceId: Type.Optional(Type.String()),
    client: stringEnum(["web", "tvos"]),
    directPlay: Type.Boolean(),
    playbackMethod: stringEnum(["direct", "hls"]),
    quality: PlaybackQuality,
    qualities: Type.Array(ref(PlaybackQualityOption), {
      description: "Selectable presets for this source; always contains `max`.",
    }),
    audioTracks: Type.Array(ref(PlaybackAudioTrack)),
    audioTrack: Type.Optional(
      Type.Integer({ description: "Index of the audio track in `streamUrl`." }),
    ),
    subtitles: Type.Array(ref(PlaybackSubtitle), {
      description: "Text tracks to overlay as WebVTT, and image tracks that must be burned in.",
    }),
    burnedSubtitle: Type.Optional(
      Type.Integer({ description: "Index of the image subtitle track burned into `streamUrl`." }),
    ),
    // The next episode in Jellyfin's list, when this item is an episode.
    nextEpisode: Type.Optional(ref(PlaybackNextEpisode)),
    // Intro/recap/credits ranges warmed from IntroDB when the season or episode was grabbed. Absent when there is no cached data for this episode.
    segments: Type.Optional(ref(IntroDbSegments)),
    trickplay: Type.Optional(ref(PlaybackTrickplay)),
  }),
);
export type PlaybackItem = Static<typeof PlaybackItem>;

export const PlaybackItemResponse = model(
  "PlaybackItemResponse",
  Type.Object(
    {
      state: PlaybackState,
      detail: Type.Optional(Type.String()),
      item: Type.Optional(ref(PlaybackItem)),
    },
    { description: "How to play the item. Upstream problems are reported in `state`." },
  ),
);
export type PlaybackItemResponse = Static<typeof PlaybackItemResponse>;

export const PlaybackReport = model(
  "PlaybackReport",
  Type.Object({
    positionTicks: Type.Optional(NonNegativeInteger),
    playSessionId: Type.Optional(PlaybackIdParam),
    mediaSourceId: Type.Optional(PlaybackIdParam),
    isPaused: Type.Optional(Type.Boolean()),
    playbackMethod: Type.Optional(stringEnum(["direct", "hls"])),
  }),
);
export type PlaybackReport = Static<typeof PlaybackReport>;
