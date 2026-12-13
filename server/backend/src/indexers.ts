import type { AppConfig } from "./config.js";
import { ApiError, UpstreamError } from "./errors.js";
import type {
  CatalogIndexer,
  IndexerCatalog,
  IndexerContentType,
  IndexerTestResult,
  ManagedIndexer,
} from "./schemas/indexers.js";
import {
  createProwlarrClient,
  type ProwlarrCategory,
  type ProwlarrField,
  type ProwlarrIndexer,
} from "./upstream/prowlarr.js";

const CATALOG_TTL_MS = 60 * 60_000;
/** Prowlarr downloads and parses several hundred definitions to list them. */
const CATALOG_TIMEOUT_MS = 30_000;
/** A connection test can wait on FlareSolverr, which allows itself 60 seconds. */
const TEST_TIMEOUT_MS = 90_000;
/** The tag `prowlarr-init` attaches its FlareSolverr proxy to. */
const FLARESOLVERR_TAG = "flaresolverr";
const DEFAULT_PRIORITY = 25;
const ANIME_CATEGORY = 5070;
/**
 * Options some anime indexers offer so that their releases carry the season or
 * year release search looks for. They are off by default in Prowlarr.
 */
const ANIME_COMPATIBILITY_FIELDS = new Set([
  "sonarr_compatibility",
  "radarr_compatibility",
  "strip_s01",
]);

type CatalogEntry = Omit<CatalogIndexer, "added">;

export interface IndexerService {
  list(): Promise<ManagedIndexer[]>;
  catalog(): Promise<IndexerCatalog>;
  add(definition: string, force: boolean): Promise<ManagedIndexer>;
  setEnabled(id: number, enabled: boolean): Promise<ManagedIndexer>;
  test(id: number): Promise<IndexerTestResult>;
  remove(id: number): Promise<void>;
}

export interface IndexerServiceOptions {
  /** Runs after the set of indexers a release search would use has changed. */
  onChanged: () => Promise<void>;
  now?: () => Date;
}

/**
 * Manage Prowlarr's indexers. Prowlarr owns the list; nothing is stored here.
 *
 * Prowlarr returns tracker passwords and cookies in an indexer's `fields`, so
 * responses are built field by field and never include them.
 */
export function createIndexerService(
  config: AppConfig,
  options: IndexerServiceOptions,
): IndexerService {
  const now = options.now ?? (() => new Date());
  let cached: { entries: CatalogEntry[]; fetchedAt: Date } | undefined;
  let loading: Promise<{ entries: CatalogEntry[]; fetchedAt: Date }> | undefined;

  function client(timeoutMs = config.requestTimeoutMs) {
    if (!config.prowlarr.apiKey) {
      throw new ApiError(
        503,
        "prowlarr_unconfigured",
        "Prowlarr is not configured. Set PROWLARR_API_KEY or keep torrent/config/prowlarr/config.xml.",
      );
    }
    return createProwlarrClient(config.prowlarr, Math.max(config.requestTimeoutMs, timeoutMs));
  }

  async function list(): Promise<ManagedIndexer[]> {
    const prowlarr = client();
    const [indexers, statuses] = await Promise.all([
      prowlarr.listIndexers(),
      // Back-off is a hint; the list is still useful without it.
      prowlarr.listIndexerStatuses().catch(() => []),
    ]);
    const retryAt = new Map<number, string>();
    for (const status of statuses) {
      const until = status.disabledTill ? new Date(status.disabledTill) : undefined;
      if (status.indexerId !== undefined && until && until.getTime() > now().getTime()) {
        retryAt.set(status.indexerId, until.toISOString());
      }
    }
    return indexers.flatMap((indexer) => {
      if (!isPositiveInteger(indexer.id)) {
        return [];
      }
      const retry = retryAt.get(indexer.id);
      return [
        {
          id: indexer.id,
          name: indexer.name?.trim() || `Indexer ${indexer.id}`,
          enabled: indexer.enable !== false,
          privacy:
            indexer.privacy === "public" || indexer.privacy === "semiPrivate"
              ? indexer.privacy
              : "private",
          contentTypes: contentTypes(indexer),
          ...(retry ? { retryAt: retry } : {}),
        },
      ];
    });
  }

  async function requireIndexer(id: number): Promise<ManagedIndexer> {
    const indexer = (await list()).find((entry) => entry.id === id);
    if (!indexer) {
      throw new ApiError(404, "indexer_not_found", "That indexer is no longer in Prowlarr");
    }
    return indexer;
  }

  function loadCatalog() {
    if (cached && now().getTime() - cached.fetchedAt.getTime() < CATALOG_TTL_MS) {
      return Promise.resolve(cached);
    }
    loading ??= client(CATALOG_TIMEOUT_MS)
      .listIndexerSchemas()
      .then((schemas) => {
        const loaded = {
          entries: schemas
            .filter(isAddable)
            .map(catalogEntry)
            .sort((left, right) => left.name.localeCompare(right.name)),
          fetchedAt: now(),
        };
        // Without its definition list Prowlarr still answers, with only the few
        // indexers built into it. Show those, but ask again next time.
        if (schemas.some((schema) => schema.implementation === "Cardigann")) {
          cached = loaded;
        }
        return loaded;
      })
      .finally(() => {
        loading = undefined;
      });
    return loading;
  }

  async function catalog(): Promise<IndexerCatalog> {
    const prowlarr = client();
    const [{ entries, fetchedAt }, configured] = await Promise.all([
      loadCatalog(),
      prowlarr.listIndexers(),
    ]);
    return {
      fetchedAt: fetchedAt.toISOString(),
      indexers: entries.map((entry) => ({
        ...entry,
        added: configured.some((indexer) => isSameIndexer(indexer, entry.definition, entry.name)),
      })),
    };
  }

  async function add(definition: string, force: boolean): Promise<ManagedIndexer> {
    const [schemas, configured, tags, profiles] = await Promise.all([
      client(CATALOG_TIMEOUT_MS).listIndexerSchemas(),
      client().listIndexers(),
      client().listTags(),
      client().listAppProfiles(),
    ]);
    const schema = schemas.find(
      (entry) => entry.definitionName === definition && isAddable(entry),
    );
    if (!schema) {
      throw new ApiError(404, "indexer_unknown", "Prowlarr has no public indexer with that name");
    }
    if (configured.some((indexer) => isSameIndexer(indexer, definition, schema.name))) {
      throw new ApiError(409, "indexer_exists", `${schema.name} is already added`);
    }

    const tag = tags.find((entry) => entry.label?.toLowerCase() === FLARESOLVERR_TAG)?.id;
    const { presets: _presets, ...template } = schema;
    const payload: ProwlarrIndexer = {
      ...template,
      id: 0,
      // Prowlarr tests an enabled indexer before saving it and skips the test
      // for a disabled one, so a forced add is enabled in a second step.
      enable: !force,
      appProfileId: profiles.find((profile) => isPositiveInteger(profile.id))?.id ?? 1,
      priority: DEFAULT_PRIORITY,
      tags: tag === undefined ? [] : [tag],
      fields: fieldsFor(schema),
    };

    const prowlarr = client(TEST_TIMEOUT_MS);
    let id: number | undefined;
    try {
      id = (await prowlarr.createIndexer(payload)).id;
    } catch (error) {
      if (!force && isRejected(error)) {
        throw new ApiError(422, "indexer_test_failed", rejectionDetail(error));
      }
      throw error;
    }
    if (!isPositiveInteger(id)) {
      throw new UpstreamError(
        "prowlarr",
        "invalid_response",
        "Prowlarr added the indexer but returned no id",
      );
    }
    if (force) {
      await prowlarr.setIndexerEnabled(id, true);
    }
    await options.onChanged();
    return requireIndexer(id);
  }

  return {
    list,
    catalog,
    add,
    async setEnabled(id, enabled) {
      const indexer = await requireIndexer(id);
      if (indexer.enabled === enabled) {
        return indexer;
      }
      await client().setIndexerEnabled(id, enabled);
      await options.onChanged();
      return { ...indexer, enabled };
    },
    async test(id) {
      await requireIndexer(id);
      const prowlarr = client(TEST_TIMEOUT_MS);
      const indexer = await prowlarr.getIndexer(id);
      try {
        await prowlarr.testIndexer(indexer);
        return { ok: true };
      } catch (error) {
        if (isRejected(error)) {
          return { ok: false, detail: rejectionDetail(error) };
        }
        throw error;
      }
    },
    async remove(id) {
      await requireIndexer(id);
      await client().deleteIndexer(id);
      await options.onChanged();
    },
  };
}

/** Public torrent sites with something churn can play; no account needed. */
function isAddable(schema: ProwlarrIndexer): boolean {
  return (
    schema.privacy === "public" &&
    schema.protocol === "torrent" &&
    Boolean(schema.definitionName && schema.name) &&
    contentTypes(schema).length > 0
  );
}

function catalogEntry(schema: ProwlarrIndexer): CatalogEntry {
  const description = schema.description?.trim();
  return {
    definition: schema.definitionName as string,
    name: schema.name as string,
    ...(description ? { description } : {}),
    ...(schema.language ? { language: schema.language } : {}),
    contentTypes: contentTypes(schema),
  };
}

function contentTypes(indexer: ProwlarrIndexer): IndexerContentType[] {
  const ids = categoryIds(indexer.capabilities?.categories ?? []);
  const types: IndexerContentType[] = [];
  if (ids.some((id) => id >= 2000 && id < 3000)) {
    types.push("movies");
  }
  if (ids.some((id) => id >= 5000 && id < 6000)) {
    types.push("tv");
  }
  if (ids.includes(ANIME_CATEGORY)) {
    types.push("anime");
  }
  return types;
}

function categoryIds(categories: ProwlarrCategory[]): number[] {
  return categories.flatMap((category) => [
    ...(category.id === undefined ? [] : [category.id]),
    ...categoryIds(category.subCategories ?? []),
  ]);
}

function fieldsFor(schema: ProwlarrIndexer): ProwlarrField[] {
  const anime = contentTypes(schema).includes("anime");
  const baseUrl = schema.indexerUrls?.[0];
  return (schema.fields ?? []).map((field) => {
    if (field.name === "baseUrl" && baseUrl) {
      return { ...field, value: baseUrl };
    }
    if (anime && field.name && ANIME_COMPATIBILITY_FIELDS.has(field.name)) {
      return { ...field, value: true };
    }
    return field;
  });
}

/** Prowlarr requires unique names, so a matching name counts as added too. */
function isSameIndexer(indexer: ProwlarrIndexer, definition: string, name?: string): boolean {
  return (
    indexer.definitionName === definition ||
    (name !== undefined && indexer.name?.toLowerCase() === name.toLowerCase())
  );
}

/** Prowlarr answers 400 when an indexer fails validation or its test. */
function isRejected(error: unknown): error is UpstreamError {
  return error instanceof UpstreamError && error.status === 400;
}

function rejectionDetail(error: UpstreamError): string {
  return error.message.replace(/^prowlarr returned HTTP 400(?:: )?/, "") ||
    "Prowlarr could not connect to this indexer";
}

function isPositiveInteger(value: number | undefined): value is number {
  return Number.isInteger(value) && (value as number) > 0;
}
