import { Type, type Static } from "typebox";

import { model, PositiveInteger, ref, stringEnum } from "./common.js";

export const DiskShareSummary = model(
  "DiskShareSummary",
  Type.Object(
    {
      enabled: Type.Boolean(),
      state: stringEnum(["ok", "unavailable"]),
      detail: Type.Optional(Type.String()),
      userCount: Type.Integer(),
      limitBytes: Type.Union([Type.Number(), Type.Null()]),
      usedBytes: Type.Number(),
      libraryBytes: Type.Number(),
      downloadBytes: Type.Number(),
      remainingBytes: Type.Union([Type.Number(), Type.Null()]),
      usedPercent: Type.Union([Type.Number(), Type.Null()]),
      nearLimit: Type.Boolean(),
      customLimit: Type.Boolean(),
    },
    { description: "The signed-in person's share of the disk." },
  ),
);
export type DiskShareSummary = Static<typeof DiskShareSummary>;

export const DeleteSuggestion = model(
  "DeleteSuggestion",
  Type.Object(
    {
      service: stringEnum(["sonarr", "radarr"]),
      kind: stringEnum(["movie", "series"]),
      arrId: Type.Integer(),
      title: Type.String(),
      year: Type.Optional(Type.Integer()),
      imageUrl: Type.Optional(Type.String()),
      sizeBytes: Type.Number(),
      lastWatchedAt: Type.Optional(
        Type.String({
          description: "Most recent watch by anyone on the server; absent when never watched.",
        }),
      ),
      downloadedAt: Type.Optional(
        Type.String({ description: "When the newest file was added to Jellyfin." }),
      ),
    },
    { description: "A title the person could delete to make room, stalest first." },
  ),
);
export type DeleteSuggestion = Static<typeof DeleteSuggestion>;

export const DeleteSuggestionsResponse = model(
  "DeleteSuggestionsResponse",
  Type.Object(
    {
      state: stringEnum(["ok", "unavailable"]),
      detail: Type.Optional(Type.String()),
      items: Type.Array(ref(DeleteSuggestion)),
    },
    { description: "Titles that could be deleted to make room." },
  ),
);
export type DeleteSuggestionsResponse = Static<typeof DeleteSuggestionsResponse>;

export const DiskShareUserShare = model(
  "DiskShareUserShare",
  Type.Object({
    profileId: Type.String(),
    jellyfinUserId: Type.String(),
    name: Type.String(),
    limitBytes: Type.Union([Type.Number(), Type.Null()]),
    customLimit: Type.Boolean(),
    usedBytes: Type.Number(),
    nearLimit: Type.Boolean(),
  }),
);
export type DiskShareUserShare = Static<typeof DiskShareUserShare>;

export const DiskShareAdminResponse = model(
  "DiskShareAdminResponse",
  Type.Object(
    {
      enabled: Type.Boolean(),
      state: stringEnum(["ok", "unavailable"]),
      detail: Type.Optional(Type.String()),
      totalBytes: Type.Optional(Type.Number()),
      equalShareBytes: Type.Optional(Type.Number()),
      userCount: Type.Integer(),
      users: Type.Array(ref(DiskShareUserShare)),
    },
    { description: "Everyone's share of the disk." },
  ),
);
export type DiskShareAdminResponse = Static<typeof DiskShareAdminResponse>;

export const DiskShareSettings = model(
  "DiskShareSettings",
  Type.Object({ enabled: Type.Boolean() }, { description: "Whether disk shares are enforced." }),
);
export type DiskShareSettings = Static<typeof DiskShareSettings>;

export const SetDiskShareLimitRequest = model(
  "SetDiskShareLimitRequest",
  Type.Object({
    limitBytes: Type.Union([PositiveInteger, Type.Null()], {
      description: "Null returns the person to an equal share.",
    }),
  }),
);
export type SetDiskShareLimitRequest = Static<typeof SetDiskShareLimitRequest>;

export const DiskShareLimitResponse = model(
  "DiskShareLimitResponse",
  Type.Object(
    { profileId: Type.String(), limitBytes: Type.Union([Type.Number(), Type.Null()]) },
    { description: "The person's new limit." },
  ),
);
export type DiskShareLimitResponse = Static<typeof DiskShareLimitResponse>;
