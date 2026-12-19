import { Type, type Static } from "typebox";

import { model, ref, RequestKind } from "./common.js";

export const DiscoverResult = model(
  "DiscoverResult",
  Type.Object({
    key: Type.String(),
    kind: RequestKind,
    imdbId: Type.String(),
    title: Type.String(),
    year: Type.Optional(Type.Integer()),
    rating: Type.Number(),
    votes: Type.Integer(),
    genres: Type.Array(Type.String()),
    imageUrl: Type.Optional(Type.String()),
    inLibrary: Type.Union([Type.Boolean(), Type.Null()]),
    libraryHref: Type.Optional(Type.String()),
  }),
);
export type DiscoverResult = Static<typeof DiscoverResult>;

export const DiscoverResponse = model(
  "DiscoverResponse",
  Type.Object({
    results: Type.Array(ref(DiscoverResult)),
    total: Type.Integer({ description: "Titles matching the type and genre filters." }),
    page: Type.Integer({ description: "1-based page number, clamped to the page count." }),
    pageCount: Type.Integer({ minimum: 1 }),
    genres: Type.Array(Type.String(), {
      description: "Genres available for the selected type.",
    }),
  }),
);
export type DiscoverResponse = Static<typeof DiscoverResponse>;
