import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";

import { requireAuth } from "../auth.js";
import type { AppConfig } from "../config.js";
import { ApiError } from "../errors.js";
import { mediaCoverUrl } from "../search.js";
import { ErrorResponse, ref, RequestKind } from "../schemas/common.js";
import {
  DiscoverResponse,
  type DiscoverResult,
} from "../schemas/discover.js";
import { createArrClient, type ArrServiceId } from "../upstream/servarr.js";

const DEFAULT_MIN_RATING = 7.5;
const DEFAULT_MIN_VOTES = 10_000;
const DEFAULT_PAGE_SIZE = 25;

interface CatalogEntry {
  tconst: string;
  kind: DiscoverResult["kind"];
  title: string;
  year?: number;
  rating: number;
  votes: number;
  genres?: string[];
}

export function registerDiscoverRoutes(app: FastifyInstance, config: AppConfig): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const posterCache = new Map<string, string | undefined>();
  const catalogPath = path.join(config.serverDir, ".churn-cache", "imdb", "top.json");
  let catalogCache: { stamp: string; entries: CatalogEntry[] } | undefined;

  async function readCatalog(): Promise<CatalogEntry[]> {
    try {
      const info = await stat(catalogPath);
      const stamp = `${info.mtimeMs}:${info.size}`;
      if (catalogCache?.stamp === stamp) {
        return catalogCache.entries;
      }
      const catalog: unknown = JSON.parse(await readFile(catalogPath, "utf8"));
      if (!Array.isArray(catalog)) {
        throw new Error("Catalogue is not an array.");
      }
      const entries = catalog as CatalogEntry[];
      catalogCache = { stamp, entries };
      return entries;
    } catch {
      throw unavailableCatalog();
    }
  }

  async function hydratePoster(
    kind: DiscoverResult["kind"],
    imdbId: string,
  ): Promise<string | undefined> {
    const serviceId: ArrServiceId = kind === "movie" ? "radarr" : "sonarr";
    const cacheKey = `${serviceId}:${imdbId}`;
    if (posterCache.has(cacheKey)) {
      return posterCache.get(cacheKey);
    }
    const service = config.services[serviceId];
    if (!service.apiKey) {
      return undefined;
    }
    try {
      const client = createArrClient(serviceId, service, config.searchTimeoutMs);
      const results = kind === "movie"
        ? await client.lookupMovie(`imdb:${imdbId}`)
        : await client.lookupSeries(`imdb:${imdbId}`);
      const match = results.find(
        (result) => result.imdbId?.toLowerCase() === imdbId.toLowerCase(),
      );
      const imageUrl = match ? mediaCoverUrl(serviceId, match.images) : undefined;
      posterCache.set(cacheKey, imageUrl);
      return imageUrl;
    } catch {
      return undefined;
    }
  }

  async function loadLibrary(
    serviceId: ArrServiceId,
  ): Promise<Map<string, number | undefined> | undefined> {
    const service = config.services[serviceId];
    if (!service.apiKey) {
      return undefined;
    }
    try {
      const client = createArrClient(serviceId, service, config.searchTimeoutMs);
      const items = new Map<string, number | undefined>();
      if (serviceId === "radarr") {
        for (const movie of await client.listMovies()) {
          const imdbId = movie.imdbId?.trim().toLowerCase();
          if (imdbId) items.set(imdbId, movie.id);
        }
      } else {
        for (const series of await client.listSeries()) {
          const imdbId = series.imdbId?.trim().toLowerCase();
          if (imdbId) items.set(imdbId, series.id);
        }
      }
      return items;
    } catch {
      return undefined;
    }
  }

  api.get("/api/discover", {
    schema: {
      operationId: "discover",
      tags: ["discover"],
      summary: "Top-rated titles from the local IMDb catalogue",
      querystring: Type.Object({
        kind: Type.Optional(RequestKind),
        genre: Type.Optional(Type.String()),
        minVotes: Type.Optional(Type.String({ pattern: "^(0|[1-9][0-9]*)$" })),
        minRating: Type.Optional(Type.String({ pattern: "^[0-9]+(\\.[0-9]+)?$" })),
        year: Type.Optional(Type.String({ pattern: "^(19|20)[0-9]{2}$" })),
        page: Type.Optional(Type.String({ pattern: "^[1-9][0-9]*$" })),
        pageSize: Type.Optional(Type.String({ pattern: "^[1-9][0-9]?$" })),
      }),
      response: {
        200: ref(DiscoverResponse),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    requireAuth(request);

    const entries = await readCatalog();
    const kind = request.query.kind;
    const genre = request.query.genre;
    const minVotes = Number(request.query.minVotes ?? DEFAULT_MIN_VOTES);
    const minRating = Number(request.query.minRating ?? DEFAULT_MIN_RATING);
    const year = request.query.year === undefined ? undefined : Number(request.query.year);
    const pageSize = Number(request.query.pageSize ?? DEFAULT_PAGE_SIZE);
    const kindEntries = kind
      ? entries.filter((item) => item.kind === kind)
      : entries;
    const genres = [...new Set(kindEntries.flatMap((item) => item.genres ?? []))]
      .sort((left, right) => left.localeCompare(right));
    const filtered = kindEntries.filter(
      (item) =>
        item.votes >= minVotes &&
        item.rating >= minRating &&
        (year === undefined || item.year === year) &&
        (!genre || item.genres?.includes(genre)),
    );
    const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
    const page = Math.min(Number(request.query.page ?? 1), pageCount);
    const start = (page - 1) * pageSize;
    const pageEntries = filtered.slice(start, start + pageSize);
    const kinds = new Set(pageEntries.map((item) => item.kind));
    const [radarrLibrary, sonarrLibrary] = await Promise.all([
      kinds.has("movie") ? loadLibrary("radarr") : Promise.resolve(undefined),
      kinds.has("series") ? loadLibrary("sonarr") : Promise.resolve(undefined),
    ]);

    const results = await Promise.all(
      pageEntries.map(async (item): Promise<DiscoverResult> => {
        const library = item.kind === "movie" ? radarrLibrary : sonarrLibrary;
        const libraryKey = item.tconst.toLowerCase();
        const libraryId = library?.get(libraryKey);
        const inLibrary = library === undefined ? null : library.has(libraryKey);
        const libraryHref =
          libraryId === undefined
            ? undefined
            : item.kind === "movie"
              ? `#/library/movie/radarr/${libraryId}`
              : `#/library/show/sonarr/${libraryId}`;
        const imageUrl = await hydratePoster(item.kind, item.tconst);
        return {
          key: `${item.kind}:${item.tconst}`,
          kind: item.kind,
          imdbId: item.tconst,
          title: item.title,
          ...(item.year === undefined ? {} : { year: item.year }),
          rating: item.rating,
          votes: item.votes,
          genres: item.genres ?? [],
          ...(imageUrl === undefined ? {} : { imageUrl }),
          inLibrary,
          ...(libraryHref === undefined ? {} : { libraryHref }),
        };
      }),
    );

    return {
      results,
      total: filtered.length,
      page,
      pageCount,
      genres,
    };
  });
}

function unavailableCatalog(): ApiError {
  return new ApiError(
    503,
    "catalog_unavailable",
    "Discover catalogue is not available. Run `node scripts/build-imdb-catalog.mjs` in server/.",
  );
}
