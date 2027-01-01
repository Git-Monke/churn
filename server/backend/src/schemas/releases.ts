import { Type, type Static } from "typebox";

import { qualities } from "../download-quality.js";
import { RELEASE_SOURCES } from "../release-source.js";
import { model, NonNegativeInteger, ref, stringEnum } from "./common.js";

/** 0 plays directly, 1 converts audio, 2 is unknown, 3 converts video. See release-compat.ts. */
export const PlaybackRank = Type.Unsafe<0 | 1 | 2 | 3>({
  type: "integer",
  enum: [0, 1, 2, 3],
  description:
    "0 plays directly, 1 needs its audio converted, 2 is unknown, 3 needs its video converted.",
});
export type PlaybackRank = Static<typeof PlaybackRank>;

export const ReleasePickReason = stringEnum(
  ["preferred", "tier_upgrade", "below_threshold", "best_effort"],
  {
    description:
      "`preferred`: right quality with enough seeders. `tier_upgrade`: a higher quality, because the preferred one had too few. `below_threshold`: the best of the preferred quality, though nothing had enough. `best_effort`: nothing matched the quality profile.",
  },
);
export type ReleasePickReason = Static<typeof ReleasePickReason>;

export const ReleasePlayback = model(
  "ReleasePlayback",
  Type.Object({
    rank: PlaybackRank,
    codec: Type.Optional(
      Type.String({
        description:
          "Video format the name states, e.g. `AV1` (usually needs converting) or `HEVC` (plays directly). Absent when the name does not say.",
      }),
    ),
    audio: Type.Optional(
      Type.String({
        description:
          "Audio that usually needs converting, e.g. `DTS`. Set even when the codec is unknown.",
      }),
    ),
  }),
);
export type ReleasePlayback = Static<typeof ReleasePlayback>;

export const ShowRelease = model(
  "ShowRelease",
  Type.Object({
    id: Type.String({
      description: "Opaque id for grabbing this release without exposing its GUID/magnet URL.",
    }),
    title: Type.String(),
    indexer: Type.Optional(Type.String()),
    sizeBytes: Type.Number(),
    quality: Type.Optional(Type.String()),
    tier: Type.Optional(
      Type.Integer({ description: "0 = 480p/SD, 1 = 720p, 2 = 1080p, 3 = 2160p; 99 = unknown." }),
    ),
    tierLabel: Type.Optional(Type.String()),
    seasonLabel: Type.String(),
    episodeLabel: Type.Optional(Type.String()),
    seasonPack: Type.Boolean({
      description:
        "True when the release is a season pack (full-season or multi-season), even if individual episodes were not parsed.",
    }),
    multiSeason: Type.Boolean(),
    approved: Type.Boolean(),
    canGrab: Type.Boolean(),
    recommended: Type.Boolean(),
    // Why this release was recommended, when it was.
    recommendation: Type.Optional(ReleasePickReason),
    rejections: Type.Array(Type.String()),
    mappedEpisodeCount: Type.Integer(),
    protocol: Type.Optional(stringEnum(["torrent", "usenet"])),
    seeders: Type.Optional(Type.Integer()),
    leechers: Type.Optional(Type.Integer()),
    ageHours: Type.Optional(Type.Number()),
    publishDate: Type.Optional(Type.String()),
    searchSeasonNumber: Type.Optional(
      Type.Integer({
        description: "Season search that produced this release, used to look it up again on grab.",
      }),
    ),
    downloadDetail: Type.Optional(
      Type.String({ description: "Why a result is visible but cannot be sent to qBittorrent." }),
    ),
    // What the release name says about direct play; the picker shows it as a note.
    playback: Type.Optional(ref(ReleasePlayback)),
    source: stringEnum(RELEASE_SOURCES, {
      description:
        "Where the video came from: `bluray`/`remux` (disc), `webdl`/`webrip` (streaming service), `tv`, `dvd`, or a pre-release copy (`cam`, `telesync`, `telecine`, `workprint`, `screener`). `unknown` when neither the arr nor the name says.",
    }),
    cam: Type.Boolean({
      description:
        "Recorded in a cinema (cam, telesync or telecine): poor picture and sound. Sorted last within its quality.",
    }),
  }),
);
export type ShowRelease = Static<typeof ShowRelease>;

export const ReleaseGroup = model(
  "ReleaseGroup",
  Type.Object({
    tier: Type.Integer({
      description: "0 = 480p/SD, 1 = 720p, 2 = 1080p, 3 = 2160p; 99 = unknown.",
    }),
    label: Type.String(),
    maxSeeders: Type.Optional(Type.Integer()),
    lowSeeders: Type.Boolean({
      description: "True when the best release in this group has fewer than 50 seeders.",
    }),
    releases: Type.Array(ref(ShowRelease), {
      description: "Direct play first, then seeders descending, size ascending, newest first.",
    }),
  }),
);
export type ReleaseGroup = Static<typeof ReleaseGroup>;

export const ReleaseIndexerState = stringEnum(["pending", "searching", "finished", "error"]);
export type ReleaseIndexerState = Static<typeof ReleaseIndexerState>;

export const ReleaseIndexerProgress = model(
  "ReleaseIndexerProgress",
  Type.Object({
    id: Type.Integer(),
    name: Type.String(),
    state: ReleaseIndexerState,
    count: Type.Integer(),
    canGrab: Type.Boolean({
      description: "True when results from this indexer can be sent to qBittorrent.",
    }),
    detail: Type.Optional(Type.String()),
  }),
);
export type ReleaseIndexerProgress = Static<typeof ReleaseIndexerProgress>;

export const ReleaseSearchProgress = model(
  "ReleaseSearchProgress",
  Type.Object({
    finished: Type.Integer(),
    total: Type.Integer(),
    indexers: Type.Array(ref(ReleaseIndexerProgress)),
  }),
);
export type ReleaseSearchProgress = Static<typeof ReleaseSearchProgress>;

export const CachedReleasesResponse = model(
  "CachedReleasesResponse",
  Type.Object(
    {
      downloadQuality: Type.Optional(stringEnum(qualities)),
      kind: stringEnum(["movie", "series-season"]),
      service: stringEnum(["radarr", "sonarr"]),
      targetId: Type.Integer(),
      seasonNumber: Type.Optional(Type.Integer()),
      episodeNumber: Type.Optional(
        Type.Integer({ description: "Set when the season results were narrowed to one episode." }),
      ),
      state: stringEnum(["ready", "searching", "error"]),
      refreshing: Type.Boolean(),
      detail: Type.Optional(Type.String()),
      fetchedAt: Type.Optional(Type.String()),
      releaseCount: Type.Integer(),
      groups: Type.Array(ref(ReleaseGroup)),
      // Per-indexer progress. Omitted by the legacy cached-release routes.
      progress: Type.Optional(ref(ReleaseSearchProgress)),
    },
    { description: "Releases found so far. Poll while `state` is `searching`." },
  ),
);
export type CachedReleasesResponse = Static<typeof CachedReleasesResponse>;

export const GrabShowReleaseResponse = model(
  "GrabShowReleaseResponse",
  Type.Object(
    { status: stringEnum(["grabbed"]), title: Type.String() },
    { description: "The release was sent to qBittorrent." },
  ),
);
export type GrabShowReleaseResponse = Static<typeof GrabShowReleaseResponse>;

const ReleaseId = Type.String({
  pattern: "^[a-f0-9]{24}$",
  description: "The `id` of a release from the release search.",
});

export const GrabMovieReleaseRequest = model(
  "GrabMovieReleaseRequest",
  Type.Object({ releaseId: ReleaseId }),
);
export type GrabMovieReleaseRequest = Static<typeof GrabMovieReleaseRequest>;

export const GrabShowReleaseRequest = model(
  "GrabShowReleaseRequest",
  Type.Object({
    seasonNumber: NonNegativeInteger,
    episodeNumber: Type.Optional(NonNegativeInteger),
    searchSeasonNumber: Type.Optional(
      Type.Integer({
        minimum: 0,
        maximum: Number.MAX_SAFE_INTEGER,
        description: "The release's own `searchSeasonNumber`, when it has one.",
      }),
    ),
    releaseId: ReleaseId,
  }),
);
export type GrabShowReleaseRequest = Static<typeof GrabShowReleaseRequest>;
