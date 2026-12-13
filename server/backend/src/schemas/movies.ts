import { Type, type Static } from "typebox";

import { ActivityItem } from "./activity.js";
import { ArrServiceState, model, ref, stringEnum, Timestamp } from "./common.js";

export const MovieDetailResponse = model(
  "MovieDetailResponse",
  Type.Object(
    {
      source: stringEnum(["jellyfin", "radarr"]),
      state: ArrServiceState,
      detail: Type.Optional(Type.String()),
      movie: Type.Object({
        title: Type.String(),
        year: Type.Optional(Type.Integer()),
        overview: Type.Optional(Type.String()),
        network: Type.Optional(Type.String()),
        rating: Type.Optional(Type.Number()),
        runtimeMinutes: Type.Optional(Type.Number()),
        imageUrl: Type.Optional(Type.String()),
        tmdbId: Type.Optional(Type.Integer()),
        imdbId: Type.Optional(Type.String()),
      }),
      jellyfinId: Type.Optional(
        Type.String({ description: "Jellyfin item id, when the movie is available to play." }),
      ),
      radarrId: Type.Optional(
        Type.Integer({ description: "Radarr movie id, when the movie is tracked in Radarr." }),
      ),
      imported: Type.Optional(
        Type.Boolean({
          description:
            "Radarr imported the file but Jellyfin does not list the movie yet: the in-between state between a finished download and a playable title.",
        }),
      ),
      // Active qBittorrent download for this movie, if any.
      download: Type.Optional(ref(ActivityItem)),
    },
    { description: "Movie details, with any active download." },
  ),
);
export type MovieDetailResponse = Static<typeof MovieDetailResponse>;

export const MovieDownloadResponse = model(
  "MovieDownloadResponse",
  Type.Object(
    {
      checkedAt: Timestamp,
      ready: Type.Boolean({
        description: "False until the full movie detail route has populated the identity cache.",
      }),
      download: Type.Optional(ref(ActivityItem)),
    },
    { description: "Live download progress for the movie." },
  ),
);
export type MovieDownloadResponse = Static<typeof MovieDownloadResponse>;

export const CancelMovieDownloadResponse = model(
  "CancelMovieDownloadResponse",
  Type.Object(
    {
      status: stringEnum(["cancelled"]),
      service: stringEnum(["radarr"]),
      queueRemoved: Type.Integer({
        description: "Number of Radarr queue records removed for this movie.",
      }),
      downloadClientRemoved: Type.Optional(
        Type.Integer({ description: "Number of untracked qBittorrent torrents removed directly." }),
      ),
    },
    { description: "The movie's download was cancelled." },
  ),
);
export type CancelMovieDownloadResponse = Static<typeof CancelMovieDownloadResponse>;
