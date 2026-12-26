import { Type, type Static } from "typebox";

import { ArrServiceState, model, ref, RequestKind, stringEnum, Timestamp } from "./common.js";

export const ActivityStatus = stringEnum(["queued", "downloading", "importing", "warning"]);
export type ActivityStatus = Static<typeof ActivityStatus>;

export const ActivityItem = model(
  "ActivityItem",
  Type.Object({
    key: Type.String(),
    service: Type.Optional(
      stringEnum(["sonarr", "radarr"], {
        description: "Present only when the qBittorrent download matched a local arr title.",
      }),
    ),
    kind: RequestKind,
    title: Type.String(),
    year: Type.Optional(Type.Integer()),
    overview: Type.Optional(Type.String()),
    network: Type.Optional(Type.String()),
    rating: Type.Optional(Type.Number()),
    runtimeMinutes: Type.Optional(Type.Number()),
    imageUrl: Type.Optional(Type.String()),
    tmdbId: Type.Optional(Type.Integer()),
    tvdbId: Type.Optional(Type.Integer()),
    imdbId: Type.Optional(Type.String()),
    movieId: Type.Optional(Type.Integer()),
    seriesId: Type.Optional(Type.Integer()),
    seasons: Type.Optional(Type.Array(Type.Integer())),
    queueCount: Type.Integer({
      description: "Number of active qBittorrent torrents represented by this item.",
    }),
    status: ActivityStatus,
    progress: Type.Number(),
    sizeBytes: Type.Optional(Type.Number()),
    sizeLeftBytes: Type.Optional(Type.Number()),
    downloadSpeedBytes: Type.Optional(
      Type.Number({
        description: "Sum of live qBittorrent download speeds over unique downloads.",
      }),
    ),
    connectedSeeders: Type.Optional(
      Type.Number({ description: "Seeds currently connected to the torrents in this item." }),
    ),
    swarmSeeders: Type.Optional(
      Type.Number({ description: "Seeds the trackers report for the swarm." }),
    ),
    timeLeft: Type.Optional(Type.String()),
    estimatedCompletionTime: Type.Optional(Type.String()),
    downloadClients: Type.Array(Type.String()),
    protocols: Type.Array(stringEnum(["torrent", "usenet"])),
    quality: Type.Optional(Type.String()),
    statusMessages: Type.Optional(Type.Array(Type.String())),
  }),
);
export type ActivityItem = Static<typeof ActivityItem>;

export const ActivityServiceState = model(
  "ActivityServiceState",
  Type.Object({
    id: stringEnum(["qbittorrent"]),
    state: ArrServiceState,
    detail: Type.Optional(Type.String()),
    count: Type.Integer(),
  }),
);
export type ActivityServiceState = Static<typeof ActivityServiceState>;

export const ReleaseRepickEvent = model(
  "ReleaseRepickEvent",
  Type.Object({
    id: Type.Integer(),
    at: Timestamp,
    service: stringEnum(["sonarr", "radarr"]),
    mediaTitle: Type.String({
      description: "Title of the movie or series, for the notice banner.",
    }),
    seasonNumber: Type.Optional(Type.Integer()),
    fromTitle: Type.String(),
    toTitle: Type.String(),
    fromReportedSeeders: Type.Optional(
      Type.Number({ description: "Seeders the indexer claimed for the release that stalled." }),
    ),
    connectedSeeds: Type.Optional(
      Type.Number({
        description: "Actual seeds qBittorrent had connected when churn gave up on it.",
      }),
    ),
    downloadSpeed: Type.Optional(
      Type.Number({ description: "Bytes/second measured when churn gave up on it." }),
    ),
    toReportedSeeders: Type.Optional(Type.Number()),
  }),
);
export type ReleaseRepickEvent = Static<typeof ReleaseRepickEvent>;

export const BlockedDownloadEvent = model(
  "BlockedDownloadEvent",
  Type.Object({
    id: Type.Integer(),
    at: Timestamp,
    name: Type.String({ description: "Torrent name as qBittorrent reported it." }),
    executable: Type.String({
      description: "Executable file that caused the download to be cancelled.",
    }),
  }),
);
export type BlockedDownloadEvent = Static<typeof BlockedDownloadEvent>;

export const ActivityResponse = model(
  "ActivityResponse",
  Type.Object(
    {
      checkedAt: Timestamp,
      services: Type.Array(ref(ActivityServiceState)),
      items: Type.Array(ref(ActivityItem)),
      total: Type.Integer(),
      detail: Type.Optional(Type.String()),
      repicks: Type.Optional(
        Type.Array(ref(ReleaseRepickEvent), {
          description: "Recent automatic release re-picks, newest first.",
        }),
      ),
      blocked: Type.Optional(
        Type.Array(ref(BlockedDownloadEvent), {
          description:
            "Recent downloads cancelled for containing an executable file, newest first.",
        }),
      ),
    },
    { description: "Active downloads grouped by title." },
  ),
);
export type ActivityResponse = Static<typeof ActivityResponse>;
