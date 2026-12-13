import { Type, type Static } from "typebox";

import { ArrServiceState, model, ref, stringEnum, Timestamp } from "./common.js";

export const MediaAddedBy = model(
  "MediaAddedBy",
  Type.Object(
    {
      id: Type.String({ description: "Jellyfin user id; stable across renames." }),
      name: Type.String({ description: "Display name captured when the title was added." }),
    },
    { description: "The Jellyfin user that requested a title through Churn." },
  ),
);
export type MediaAddedBy = Static<typeof MediaAddedBy>;

export const LibraryState = stringEnum([
  "ok",
  "setup_required",
  "unconfigured",
  "unauthorized",
  "unreachable",
]);
export type LibraryState = Static<typeof LibraryState>;

export const LibraryItem = model(
  "LibraryItem",
  Type.Object({
    id: Type.String(),
    name: Type.String(),
    type: stringEnum(["Movie", "Series"]),
    year: Type.Optional(Type.Integer()),
    overview: Type.Optional(Type.String()),
    rating: Type.Optional(Type.Number()),
    officialRating: Type.Optional(Type.String()),
    genres: Type.Optional(Type.Array(Type.String())),
    runtimeMinutes: Type.Optional(Type.Number()),
    imageUrl: Type.Optional(Type.String()),
    tmdbId: Type.Optional(Type.Integer()),
    tvdbId: Type.Optional(Type.Integer()),
    imdbId: Type.Optional(Type.String()),
    addedAt: Type.Optional(
      Type.String({
        format: "date-time",
        description:
          "When Jellyfin added the title or, for a series, its newest episode if that is later.",
      }),
    ),
    addedBy: Type.Optional(ref(MediaAddedBy)),
  }),
);
export type LibraryItem = Static<typeof LibraryItem>;

export const LibraryResponse = model(
  "LibraryResponse",
  Type.Object(
    {
      source: stringEnum(["jellyfin"]),
      state: LibraryState,
      items: Type.Array(ref(LibraryItem)),
      total: Type.Integer(),
      detail: Type.Optional(Type.String()),
    },
    {
      description:
        "The signed-in person's library. Upstream problems are reported in `state`, not as an error.",
    },
  ),
);
export type LibraryResponse = Static<typeof LibraryResponse>;

export const ContinueWatchingItem = model(
  "ContinueWatchingItem",
  Type.Object(
    {
      id: Type.String(),
      kind: stringEnum(["movie", "episode"]),
      title: Type.String({ description: "Series name for episodes, movie title for films." }),
      episodeTitle: Type.Optional(
        Type.String({ description: "Episode title; absent for movies." }),
      ),
      seriesId: Type.Optional(Type.String()),
      seasonNumber: Type.Optional(Type.Integer()),
      episodeNumber: Type.Optional(Type.Integer()),
      runtimeTicks: Type.Optional(Type.Integer()),
      positionTicks: Type.Integer(),
      playedPercentage: Type.Number({ description: "Played percentage, 0–100." }),
      upNext: Type.Optional(
        Type.Boolean({
          description:
            "The episode after the last completed one, offered before it is started. `positionTicks` and `playedPercentage` are 0 for these cards.",
        }),
      ),
      imageUrl: Type.Optional(Type.String()),
      lastPlayedDate: Type.Optional(Type.String()),
    },
    { description: "One partly watched title, straight from Jellyfin's per-user resume list." },
  ),
);
export type ContinueWatchingItem = Static<typeof ContinueWatchingItem>;

export const ContinueWatchingResponse = model(
  "ContinueWatchingResponse",
  Type.Object(
    {
      source: stringEnum(["jellyfin"]),
      state: LibraryState,
      items: Type.Array(ref(ContinueWatchingItem)),
      detail: Type.Optional(Type.String()),
    },
    {
      description:
        "Partly watched titles and next episodes. Upstream problems are reported in `state`.",
    },
  ),
);
export type ContinueWatchingResponse = Static<typeof ContinueWatchingResponse>;

export const RequestedLibraryItem = model(
  "RequestedLibraryItem",
  Type.Object(
    {
      key: Type.String(),
      service: stringEnum(["sonarr", "radarr"]),
      kind: stringEnum(["movie", "series"]),
      arrId: Type.Integer(),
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
      addedAt: Type.Optional(
        Type.String({
          format: "date-time",
          description: "When the title was added to Sonarr/Radarr.",
        }),
      ),
      addedBy: Type.Optional(ref(MediaAddedBy)),
      available: Type.Boolean({
        description:
          "Arr import hint: the arr has a file, but only Jellyfin can say whether the title is playable. Used for scan-state and release-prefetch decisions, never for the Available badge or play links.",
      }),
    },
    { description: "A title tracked by Sonarr/Radarr, whether or not it has downloaded yet." },
  ),
);
export type RequestedLibraryItem = Static<typeof RequestedLibraryItem>;

export const RequestedLibraryServiceState = model(
  "RequestedLibraryServiceState",
  Type.Object({
    id: stringEnum(["sonarr", "radarr"]),
    state: ArrServiceState,
    detail: Type.Optional(Type.String()),
    count: Type.Integer(),
  }),
);
export type RequestedLibraryServiceState = Static<typeof RequestedLibraryServiceState>;

export const RequestedLibraryResponse = model(
  "RequestedLibraryResponse",
  Type.Object(
    {
      checkedAt: Timestamp,
      services: Type.Array(ref(RequestedLibraryServiceState)),
      items: Type.Array(ref(RequestedLibraryItem)),
      total: Type.Integer(),
    },
    { description: "Titles tracked by Sonarr and Radarr." },
  ),
);
export type RequestedLibraryResponse = Static<typeof RequestedLibraryResponse>;

export const CancelLibraryItemResponse = model(
  "CancelLibraryItemResponse",
  Type.Object(
    {
      status: stringEnum(["cancelled"]),
      service: stringEnum(["sonarr", "radarr"]),
      kind: stringEnum(["movie", "series"]),
      id: Type.Integer(),
      queueRemoved: Type.Integer({
        description: "Number of Sonarr/Radarr queue records removed for this title.",
      }),
    },
    { description: "The title was removed from Sonarr or Radarr." },
  ),
);
export type CancelLibraryItemResponse = Static<typeof CancelLibraryItemResponse>;

export const CancelJellyfinItemResponse = model(
  "CancelJellyfinItemResponse",
  Type.Object(
    {
      status: stringEnum(["cancelled"]),
      service: stringEnum(["jellyfin"]),
      kind: stringEnum(["movie", "series"]),
      id: Type.String(),
    },
    { description: "The title was removed from Jellyfin." },
  ),
);
export type CancelJellyfinItemResponse = Static<typeof CancelJellyfinItemResponse>;
