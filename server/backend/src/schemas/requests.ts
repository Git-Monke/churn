import { Type, type Static } from "typebox";

import { ArrServiceState, model, PositiveInteger, ref, stringEnum, Timestamp } from "./common.js";

export const ArrQualityProfile = model(
  "ArrQualityProfile",
  Type.Object({ id: Type.Integer(), name: Type.String() }),
);
export type ArrQualityProfile = Static<typeof ArrQualityProfile>;

export const ArrRootFolder = model(
  "ArrRootFolder",
  Type.Object({
    path: Type.String(),
    accessible: Type.Boolean(),
    freeSpace: Type.Optional(Type.Number()),
  }),
);
export type ArrRootFolder = Static<typeof ArrRootFolder>;

export const ArrRequestDefaults = model(
  "ArrRequestDefaults",
  Type.Object({
    qualityProfileId: Type.Optional(Type.Integer()),
    rootFolderPath: Type.Optional(Type.String()),
  }),
);
export type ArrRequestDefaults = Static<typeof ArrRequestDefaults>;

export const ArrRequestOptions = model(
  "ArrRequestOptions",
  Type.Object({
    id: stringEnum(["sonarr", "radarr"]),
    state: ArrServiceState,
    detail: Type.Optional(Type.String()),
    qualityProfiles: Type.Array(ref(ArrQualityProfile)),
    rootFolders: Type.Array(ref(ArrRootFolder)),
    defaults: ref(ArrRequestDefaults),
  }),
);
export type ArrRequestOptions = Static<typeof ArrRequestOptions>;

export const RequestOptionsResponse = model(
  "RequestOptionsResponse",
  Type.Object(
    {
      checkedAt: Timestamp,
      services: Type.Object({ sonarr: ref(ArrRequestOptions), radarr: ref(ArrRequestOptions) }),
    },
    { description: "Quality profiles and folders available for requests." },
  ),
);
export type RequestOptionsResponse = Static<typeof RequestOptionsResponse>;

export const CreateRequestResponse = model(
  "CreateRequestResponse",
  Type.Object(
    {
      status: stringEnum(["added", "already_exists"]),
      service: stringEnum(["sonarr", "radarr"]),
      title: Type.String(),
      year: Type.Optional(Type.Integer()),
      id: Type.Optional(Type.Integer()),
      searching: Type.Optional(
        Type.Boolean({
          description: "True when churn started warming the release cache in the background.",
        }),
      ),
    },
    { description: "The title was added, or was already there." },
  ),
);
export type CreateRequestResponse = Static<typeof CreateRequestResponse>;

export const RequestOptionsInput = model(
  "RequestOptionsInput",
  Type.Object({
    qualityProfileId: Type.Optional(PositiveInteger),
    rootFolderPath: Type.Optional(Type.String({ pattern: "\\S" })),
  }),
);
export type RequestOptionsInput = Static<typeof RequestOptionsInput>;

export const CreateMovieRequest = model(
  "CreateMovieRequest",
  Type.Object({
    kind: stringEnum(["movie"]),
    tmdbId: Type.Optional(PositiveInteger),
    imdbId: Type.Optional(Type.String({ pattern: "^tt[0-9]{7,}$" })),
    options: Type.Optional(ref(RequestOptionsInput)),
  }),
);
export type CreateMovieRequest = Static<typeof CreateMovieRequest>;

export const CreateSeriesRequest = model(
  "CreateSeriesRequest",
  Type.Object({
    kind: stringEnum(["series"]),
    tvdbId: Type.Optional(PositiveInteger),
    imdbId: Type.Optional(Type.String({ pattern: "^tt[0-9]{7,}$" })),
    options: Type.Optional(ref(RequestOptionsInput)),
  }),
);
export type CreateSeriesRequest = Static<typeof CreateSeriesRequest>;
