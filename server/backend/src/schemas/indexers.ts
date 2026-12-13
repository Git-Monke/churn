import { Type, type Static } from "typebox";

import { model, PositiveInteger, ref, stringEnum, Timestamp } from "./common.js";

export const IndexerContentType = stringEnum(["movies", "tv", "anime"]);
export type IndexerContentType = Static<typeof IndexerContentType>;

const ContentTypes = Type.Array(IndexerContentType, {
  description: "What churn can find there. Anime is also listed as `tv`.",
});

export const ManagedIndexer = model(
  "ManagedIndexer",
  Type.Object(
    {
      id: PositiveInteger,
      name: Type.String(),
      enabled: Type.Boolean(),
      privacy: stringEnum(["public", "semiPrivate", "private"]),
      contentTypes: ContentTypes,
      retryAt: Type.Optional(
        Type.String({
          format: "date-time",
          description: "Set while Prowlarr is skipping this indexer after repeated failures.",
        }),
      ),
    },
    { description: "An indexer set up in Prowlarr." },
  ),
);
export type ManagedIndexer = Static<typeof ManagedIndexer>;

export const CatalogIndexer = model(
  "CatalogIndexer",
  Type.Object(
    {
      definition: Type.String({ description: "Pass this to `POST /api/indexers`." }),
      name: Type.String(),
      description: Type.Optional(Type.String()),
      language: Type.Optional(Type.String({ description: "Language tag such as `en-US`." })),
      contentTypes: ContentTypes,
      added: Type.Boolean({ description: "Already set up in Prowlarr." }),
    },
    { description: "A public indexer Prowlarr knows how to search." },
  ),
);
export type CatalogIndexer = Static<typeof CatalogIndexer>;

export const IndexerCatalog = model(
  "IndexerCatalog",
  Type.Object({ fetchedAt: Timestamp, indexers: Type.Array(ref(CatalogIndexer)) }),
);
export type IndexerCatalog = Static<typeof IndexerCatalog>;

export const AddIndexerRequest = model(
  "AddIndexerRequest",
  Type.Object({
    definition: Type.String({ minLength: 1, maxLength: 128 }),
    force: Type.Optional(
      Type.Boolean({ description: "Add it without testing the connection first." }),
    ),
  }),
);
export type AddIndexerRequest = Static<typeof AddIndexerRequest>;

export const UpdateIndexerRequest = model(
  "UpdateIndexerRequest",
  Type.Object({ enabled: Type.Boolean() }),
);
export type UpdateIndexerRequest = Static<typeof UpdateIndexerRequest>;

export const IndexerTestResult = model(
  "IndexerTestResult",
  Type.Object({
    ok: Type.Boolean(),
    detail: Type.Optional(Type.String({ description: "Why the test failed." })),
  }),
);
export type IndexerTestResult = Static<typeof IndexerTestResult>;
