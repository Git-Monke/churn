import { Type, type Static } from "typebox";

import { ActivityStatus } from "./activity.js";
import { ArrServiceState, model, ref, stringEnum, Timestamp } from "./common.js";

export const ShowSource = stringEnum(["jellyfin", "sonarr"]);
export type ShowSource = Static<typeof ShowSource>;

export const ShowAvailability = stringEnum(["jellyfin", "missing", "upcoming"]);
export type ShowAvailability = Static<typeof ShowAvailability>;

export const ShowDownload = model(
  "ShowDownload",
  Type.Object({
    status: ActivityStatus,
    progress: Type.Number(),
    timeLeft: Type.Optional(Type.String()),
    estimatedCompletionTime: Type.Optional(Type.String()),
    sizeBytes: Type.Optional(Type.Number()),
    sizeLeftBytes: Type.Optional(Type.Number()),
    downloadSpeedBytes: Type.Optional(
      Type.Number({ description: "Current qBittorrent download speed in bytes/second." }),
    ),
    connectedSeeders: Type.Optional(
      Type.Integer({ description: "Seeds currently connected to the torrent." }),
    ),
    swarmSeeders: Type.Optional(
      Type.Integer({ description: "Seeds the tracker reports for the swarm." }),
    ),
    downloadClient: Type.Optional(Type.String()),
    protocol: Type.Optional(stringEnum(["torrent", "usenet"])),
    quality: Type.Optional(Type.String()),
    seasonPack: Type.Optional(Type.Boolean()),
    untracked: Type.Optional(
      Type.Boolean({
        description: "Found directly in qBittorrent because Sonarr has no queue record for it.",
      }),
    ),
    statusMessages: Type.Optional(Type.Array(Type.String())),
  }),
);
export type ShowDownload = Static<typeof ShowDownload>;

export const ShowEpisode = model(
  "ShowEpisode",
  Type.Object({
    key: Type.String(),
    seasonNumber: Type.Integer(),
    episodeNumber: Type.Integer(),
    title: Type.String(),
    overview: Type.Optional(Type.String()),
    airDate: Type.Optional(Type.String()),
    runtimeMinutes: Type.Optional(Type.Number()),
    imageUrl: Type.Optional(Type.String()),
    monitored: Type.Optional(Type.Boolean()),
    jellyfinId: Type.Optional(
      Type.String({ description: "Jellyfin episode id, used to open the in-app player." }),
    ),
    availability: ShowAvailability,
    imported: Type.Optional(
      Type.Boolean({
        description: "Sonarr has a file, but Jellyfin has not indexed it yet (not playable).",
      }),
    ),
    download: Type.Optional(ref(ShowDownload)),
    played: Type.Optional(
      Type.Boolean({
        description: "Jellyfin's own per-user watched flag; absent without user data.",
      }),
    ),
    progressPercent: Type.Optional(
      Type.Number({
        description:
          "How far the signed-in user got, 1–99. Only set for a started episode that Jellyfin does not consider played.",
      }),
    ),
    lastPlayedDate: Type.Optional(
      Type.String({ description: "Last play time for this user; ranks resume targets." }),
    ),
  }),
);
export type ShowEpisode = Static<typeof ShowEpisode>;

export const ShowSeason = model(
  "ShowSeason",
  Type.Object({
    seasonNumber: Type.Integer(),
    name: Type.String(),
    episodeCount: Type.Integer(),
    availableCount: Type.Integer(),
    downloadingCount: Type.Integer(),
  }),
);
export type ShowSeason = Static<typeof ShowSeason>;

export const ShowSeriesSummary = model(
  "ShowSeriesSummary",
  Type.Object({
    title: Type.String(),
    year: Type.Optional(Type.Integer()),
    overview: Type.Optional(Type.String()),
    network: Type.Optional(Type.String()),
    rating: Type.Optional(Type.Number()),
    imageUrl: Type.Optional(Type.String()),
    tvdbId: Type.Optional(Type.Integer()),
    tmdbId: Type.Optional(Type.Integer()),
    imdbId: Type.Optional(Type.String()),
  }),
);
export type ShowSeriesSummary = Static<typeof ShowSeriesSummary>;

export const ShowDetailResponse = model(
  "ShowDetailResponse",
  Type.Object(
    {
      source: ShowSource,
      state: ArrServiceState,
      detail: Type.Optional(Type.String()),
      warnings: Type.Optional(Type.Array(Type.String())),
      series: ref(ShowSeriesSummary),
      sonarrId: Type.Optional(
        Type.Integer({
          description: "Sonarr series id when this show is tracked there, regardless of source.",
        }),
      ),
      scanning: Type.Optional(
        Type.Boolean({
          description: "Jellyfin returned no episodes and a library scan is in flight.",
        }),
      ),
      defaultSeason: Type.Optional(Type.Integer()),
      seasons: Type.Array(ref(ShowSeason)),
      episodes: Type.Array(ref(ShowEpisode)),
    },
    { description: "Seasons and episodes, with any active downloads." },
  ),
);
export type ShowDetailResponse = Static<typeof ShowDetailResponse>;

export const ShowDownloadsResponse = model(
  "ShowDownloadsResponse",
  Type.Object(
    {
      checkedAt: Timestamp,
      ready: Type.Boolean({
        description: "False until the full show detail route has populated the identity cache.",
      }),
      downloads: Type.Record(Type.String(), ref(ShowDownload), {
        description: "Keyed by ShowEpisode.key.",
      }),
    },
    { description: "Live download progress per episode." },
  ),
);
export type ShowDownloadsResponse = Static<typeof ShowDownloadsResponse>;

export const CancelEpisodeDownloadResponse = model(
  "CancelEpisodeDownloadResponse",
  Type.Object(
    {
      status: stringEnum(["cancelled"]),
      service: stringEnum(["sonarr"]),
      seriesId: Type.Integer(),
      seasonNumber: Type.Integer(),
      episodeNumber: Type.Integer(),
      queueRemoved: Type.Integer({
        description: "Number of Sonarr queue records removed for this episode's download.",
      }),
      downloadClientRemoved: Type.Optional(
        Type.Integer({ description: "Number of untracked qBittorrent torrents removed directly." }),
      ),
      seasonPack: Type.Boolean({
        description: "True when the cancelled download was a season pack.",
      }),
    },
    { description: "The episode's download was cancelled." },
  ),
);
export type CancelEpisodeDownloadResponse = Static<typeof CancelEpisodeDownloadResponse>;
