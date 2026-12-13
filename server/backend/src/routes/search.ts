import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";

import type { AppConfig, ServiceConfig } from "../config.js";
import { requireAuth, type AuthContext } from "../auth.js";
import { ApiError, UpstreamError } from "../errors.js";
import {
  isAllowedArtworkUrl,
  mapMovieResource,
  mapSeriesResource,
  rankSearchResults,
} from "../search.js";
import { ErrorResponse, fileContent, ref } from "../schemas/common.js";
import { SearchResponse, type SearchResult, type SearchServiceState } from "../schemas/search.js";
import { createJellyfinClient, mapJellyfinItem } from "../upstream/jellyfin.js";
import { createArrClient, type ArrServiceId } from "../upstream/servarr.js";
import { errorMessage, stateForError } from "../upstream/states.js";

interface ServiceSearch {
  results: SearchResult[];
  status: SearchServiceState;
}

export function registerSearchRoutes(app: FastifyInstance, config: AppConfig): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get("/api/search", {
    schema: {
      operationId: "search",
      tags: ["search"],
      summary: "Search for movies and series to request",
      querystring: Type.Object({ q: Type.String({ description: "1–120 characters after trimming." }) }),
      response: {
        200: ref(SearchResponse),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const auth = requireAuth(request);
    const query = parseSearchQuery(request.query.q);
    const timeoutMs = Math.max(config.requestTimeoutMs, config.searchTimeoutMs);
    const jellyfin = await loadJellyfinAvailability(config, auth);
    const [sonarr, radarr] = await Promise.all([
      searchSonarr(config.services.sonarr, query, timeoutMs, jellyfin),
      searchRadarr(config.services.radarr, query, timeoutMs, jellyfin),
    ]);

    const response: SearchResponse = {
      query,
      searchedAt: new Date().toISOString(),
      results: rankSearchResults([...sonarr.results, ...radarr.results], query),
      services: [sonarr.status, radarr.status],
    };
    return response;
  });

  app.get<{ Params: { service: string }; Querystring: { url: string } }>(
    "/api/search/images/:service",
    {
      schema: {
        operationId: "getSearchImage",
        tags: ["search"],
        summary: "Get artwork for a search result",
        description: "Use the `imageUrl` of a search result; it already points here.",
        params: Type.Object({
          // Unknown services are a 404 from the handler, so this is not an enum.
          service: Type.String({ description: "`sonarr` or `radarr`." }),
        }),
        querystring: Type.Object({
          url: Type.String({ description: "Artwork address on a host churn allows." }),
        }),
        response: {
          200: fileContent("image/*", "The image."),
          default: ref(ErrorResponse),
        },
      },
    },
    async (request, reply) => {
      const service = parseImageService(request.params.service);
      const url = parseImageUrl(request.query.url);
      const serviceConfig = config.services[service];

      const client = createArrClient(service, serviceConfig, config.requestTimeoutMs);
      try {
        const image = await client.getRemoteImage(url);
        if (!image) {
          throw new ApiError(404, "image_not_found", "Image not found");
        }
        reply.header("cache-control", "public, max-age=86400");
        return reply.type(image.contentType).send(image.body);
      } catch (error) {
        if (error instanceof ApiError) {
          throw error;
        }
        if (error instanceof UpstreamError) {
          if (error.status === 404) {
            throw new ApiError(404, "image_not_found", "Image not found");
          }
          throw new ApiError(502, `${service}_image_failed`, error.message);
        }
        throw error;
      }
    },
  );
}

async function searchSonarr(
  service: ServiceConfig,
  query: string,
  timeoutMs: number,
  jellyfin: JellyfinAvailability | undefined,
): Promise<ServiceSearch> {
  if (!service.apiKey) {
    return failedSearch("sonarr", "unconfigured", unconfiguredDetail("sonarr"));
  }

  const client = createArrClient("sonarr", service, timeoutMs);
  const [lookup, library] = await Promise.allSettled([
    client.lookupSeries(query),
    client.listSeries(),
  ]);

  if (lookup.status === "rejected") {
    return failedSearch("sonarr", stateForError(lookup.reason), errorMessage(lookup.reason));
  }

  const libraryByTvdbId =
    library.status === "fulfilled"
      ? new Map(
          library.value
            .filter((series) => series.tvdbId !== undefined)
            .map((series) => [series.tvdbId, series] as const),
        )
      : null;
  const detail =
    library.status === "rejected"
      ? `Could not check the Sonarr library: ${errorMessage(library.reason)}`
      : undefined;

  const results = lookup.value
    .map((series) => {
      const existing =
        series.tvdbId !== undefined ? libraryByTvdbId?.get(series.tvdbId) : undefined;
      return mapSeriesResource(
        series,
        libraryByTvdbId
          ? existing !== undefined
          : series.id !== undefined && series.id > 0
            ? true
            : null,
        series.tvdbId !== undefined && jellyfin
          ? jellyfin.tvdbIds.has(series.tvdbId)
          : undefined,
      );
    })
    .filter((result): result is SearchResult => result !== null);

  return { results, status: { id: "sonarr", state: "ok", count: results.length, detail } };
}

async function searchRadarr(
  service: ServiceConfig,
  query: string,
  timeoutMs: number,
  jellyfin: JellyfinAvailability | undefined,
): Promise<ServiceSearch> {
  if (!service.apiKey) {
    return failedSearch("radarr", "unconfigured", unconfiguredDetail("radarr"));
  }

  const client = createArrClient("radarr", service, timeoutMs);
  const [lookup, library] = await Promise.allSettled([
    client.lookupMovie(query),
    client.listMovies(),
  ]);

  if (lookup.status === "rejected") {
    return failedSearch("radarr", stateForError(lookup.reason), errorMessage(lookup.reason));
  }

  const libraryByTmdbId =
    library.status === "fulfilled"
      ? new Map(
          library.value
            .filter((movie) => movie.tmdbId !== undefined)
            .map((movie) => [movie.tmdbId, movie] as const),
        )
      : null;
  const detail =
    library.status === "rejected"
      ? `Could not check the Radarr library: ${errorMessage(library.reason)}`
      : undefined;

  const results = lookup.value
    .map((movie) => {
      const existing =
        movie.tmdbId !== undefined ? libraryByTmdbId?.get(movie.tmdbId) : undefined;
      return mapMovieResource(
        movie,
        libraryByTmdbId
          ? existing !== undefined
          : movie.id !== undefined && movie.id > 0
            ? true
            : null,
        movie.tmdbId !== undefined && jellyfin
          ? jellyfin.tmdbIds.has(movie.tmdbId)
          : undefined,
      );
    })
    .filter((result): result is SearchResult => result !== null);

  return { results, status: { id: "radarr", state: "ok", count: results.length, detail } };
}

interface JellyfinAvailability {
  tvdbIds: Set<number>;
  tmdbIds: Set<number>;
}

/** Playability in search results comes only from the signed-in Jellyfin user. */
async function loadJellyfinAvailability(
  config: AppConfig,
  auth: AuthContext,
): Promise<JellyfinAvailability | undefined> {
  const service = config.services.jellyfin;
  const client = createJellyfinClient(service, config.requestTimeoutMs, auth.accessToken, {
      deviceId: auth.deviceId,
    });
  try {
    const items = (await client.listLibrary(auth.user.id))
      .map(mapJellyfinItem)
      .filter((item): item is NonNullable<typeof item> => item !== null);
    const tvdbIds = new Set<number>();
    const tmdbIds = new Set<number>();
    for (const item of items) {
      if (item.type === "Series" && item.tvdbId !== undefined) {
        tvdbIds.add(item.tvdbId);
      }
      if (item.type === "Movie" && item.tmdbId !== undefined) {
        tmdbIds.add(item.tmdbId);
      }
    }
    return { tvdbIds, tmdbIds };
  } catch {
    return undefined;
  }
}

function parseSearchQuery(value: string): string {
  const query = value.trim();
  // One character is enough: "9" and "M" are real titles.
  if (query.length === 0) {
    throw new ApiError(400, "invalid_request", "Search query is required");
  }
  if (query.length > 120) {
    throw new ApiError(400, "invalid_request", "Search query must be 120 characters or fewer");
  }
  return query;
}

function failedSearch(
  id: "sonarr" | "radarr",
  state: SearchServiceState["state"],
  detail: string,
): ServiceSearch {
  return { results: [], status: { id, state, detail, count: 0 } };
}

function unconfiguredDetail(id: "sonarr" | "radarr"): string {
  return `API key not found; set ${id.toUpperCase()}_API_KEY or keep server/config/${id}/config.xml`;
}


function parseImageService(value: string): ArrServiceId {
  if (value !== "sonarr" && value !== "radarr") {
    throw new ApiError(404, "unknown_service", "Image service must be sonarr or radarr");
  }
  return value;
}

function parseImageUrl(value: string): string {
  if (!isAllowedArtworkUrl(value)) {
    throw new ApiError(400, "invalid_url", "Invalid image URL");
  }
  return value;
}
