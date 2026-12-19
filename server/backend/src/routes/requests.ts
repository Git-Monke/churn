import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";

import { requireAuth } from "../auth.js";
import type { AppConfig, ServiceConfig } from "../config.js";
import { ApiError } from "../errors.js";
import {
  type MediaAttributionStore,
  type MediaAddedBy,
} from "../media-attribution.js";
import { movieMetadataEntry, seriesMetadataEntry, type MediaCache } from "../media-cache.js";
import type { ReleaseSearchService } from "../release-search.js";
import {
  pickDefaultQualityProfile,
  pickDefaultRootFolder,
  toQualityProfiles,
  toRootFolders,
} from "../search.js";
import { ErrorResponse, ref } from "../schemas/common.js";
import {
  CreateMovieRequest,
  CreateRequestResponse,
  CreateSeriesRequest,
  RequestOptionsResponse,
  type ArrRequestOptions,
  type RequestOptionsInput,
} from "../schemas/requests.js";
import { errorMessage, stateForError } from "../upstream/states.js";
import {
  createArrClient,
  type ArrServiceId,
  type ServarrMovieResource,
  type ServarrQualityProfile,
  type ServarrRootFolder,
  type ServarrSeriesResource,
} from "../upstream/servarr.js";

export function registerRequestRoutes(
  app: FastifyInstance,
  config: AppConfig,
  mediaCache: MediaCache,
  releaseSearch: ReleaseSearchService,
  mediaAttribution: MediaAttributionStore,
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get("/api/requests/options", {
    schema: {
      operationId: "getRequestOptions",
      tags: ["requests"],
      summary: "List quality profiles and folders",
      response: {
        200: ref(RequestOptionsResponse),
        default: ref(ErrorResponse),
      },
    },
  }, async (_request, reply) => {
    reply.header("cache-control", "no-store");
    const checkedAt = new Date().toISOString();
    const timeoutMs = Math.max(config.requestTimeoutMs, config.searchTimeoutMs);
    const [sonarr, radarr] = await Promise.all([
      loadRequestOptions("sonarr", config.services.sonarr, timeoutMs),
      loadRequestOptions("radarr", config.services.radarr, timeoutMs),
    ]);
    const response: RequestOptionsResponse = {
      checkedAt,
      services: { sonarr, radarr },
    };
    return response;
  });

  api.post("/api/requests", {
    schema: {
      operationId: "createRequest",
      tags: ["requests"],
      summary: "Request a movie or series",
      description: "Adds the title and starts a release search. It does not start a download.",
      body: Type.Union([ref(CreateMovieRequest), ref(CreateSeriesRequest)]),
      response: {
        200: ref(CreateRequestResponse),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const auth = requireAuth(request);
    const input = request.body;
    const lookupTerm =
      input.kind === "movie"
        ? input.tmdbId !== undefined
          ? `tmdb:${input.tmdbId}`
          : input.imdbId !== undefined
            ? `imdb:${input.imdbId}`
            : undefined
        : input.tvdbId !== undefined
          ? `tvdb:${input.tvdbId}`
          : input.imdbId !== undefined
            ? `imdb:${input.imdbId}`
            : undefined;
    if (!lookupTerm) {
      throw new ApiError(
        400,
        "invalid_request",
        input.kind === "movie"
          ? "tmdbId or imdbId is required for a movie request"
          : "tvdbId or imdbId is required for a series request",
      );
    }
    const service: ArrServiceId = input.kind === "movie" ? "radarr" : "sonarr";
    const serviceConfig = config.services[service];
    if (!serviceConfig.apiKey) {
      throw new ApiError(
        503,
        `${service}_unconfigured`,
        `Set ${service.toUpperCase()}_API_KEY or keep server/config/${service}/config.xml`,
      );
    }

    const timeoutMs = Math.max(config.requestTimeoutMs, config.searchTimeoutMs);
    const client = createArrClient(service, serviceConfig, timeoutMs);
    const term = lookupTerm;
    const [lookupResult, libraryResult, profileResult, folderResult] = await Promise.allSettled([
      input.kind === "movie" ? client.lookupMovie(term) : client.lookupSeries(term),
      input.kind === "movie" ? client.listMovies() : client.listSeries(),
      client.getQualityProfiles(),
      client.getRootFolders(),
    ]);

    if (lookupResult.status === "rejected") {
      throw lookupResult.reason;
    }
    if (libraryResult.status === "rejected") {
      throw libraryResult.reason;
    }
    if (profileResult.status === "rejected") {
      throw profileResult.reason;
    }
    if (folderResult.status === "rejected") {
      throw folderResult.reason;
    }

    return input.kind === "movie"
      ? addMovieRequest(
          client,
          mediaCache,
          releaseSearch,
          mediaAttribution,
          { id: auth.user.id, name: auth.user.name },
          input,
          lookupResult.value as ServarrMovieResource[],
          libraryResult.value as ServarrMovieResource[],
          profileResult.value,
          folderResult.value,
        )
      : addSeriesRequest(
          client,
          mediaCache,
          releaseSearch,
          mediaAttribution,
          { id: auth.user.id, name: auth.user.name },
          input,
          lookupResult.value as ServarrSeriesResource[],
          libraryResult.value as ServarrSeriesResource[],
          profileResult.value,
          folderResult.value,
        );
  });
}

async function loadRequestOptions(
  id: ArrServiceId,
  service: ServiceConfig,
  timeoutMs: number,
): Promise<ArrRequestOptions> {
  if (!service.apiKey) {
    return {
      id,
      state: "unconfigured",
      detail: `API key not found; set ${id.toUpperCase()}_API_KEY or keep server/config/${id}/config.xml`,
      qualityProfiles: [],
      rootFolders: [],
      defaults: defaultOptions(id),
    };
  }

  const client = createArrClient(id, service, timeoutMs);
  const [profileResult, folderResult] = await Promise.allSettled([
    client.getQualityProfiles(),
    client.getRootFolders(),
  ]);

  const profiles: ServarrQualityProfile[] =
    profileResult.status === "fulfilled" ? profileResult.value : [];
  const folders: ServarrRootFolder[] =
    folderResult.status === "fulfilled" ? folderResult.value : [];
  const failure = [profileResult, folderResult].find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );

  if (failure) {
    return {
      id,
      state: stateForError(failure.reason),
      detail: errorMessage(failure.reason),
      qualityProfiles: toQualityProfiles(profiles),
      rootFolders: toRootFolders(folders),
      defaults: defaultOptions(id, profiles, folders),
    };
  }

  return {
    id,
    state: "ok",
    qualityProfiles: toQualityProfiles(profiles),
    rootFolders: toRootFolders(folders),
    defaults: defaultOptions(id, profiles, folders),
  };
}

function defaultOptions(
  _id: ArrServiceId,
  profiles: ServarrQualityProfile[] = [],
  folders: ServarrRootFolder[] = [],
) {
  const profile = pickDefaultQualityProfile(profiles);
  const folder = pickDefaultRootFolder(folders);
  return {
    qualityProfileId: profile?.id,
    rootFolderPath: folder?.path,
  };
}

async function addMovieRequest(
  client: ReturnType<typeof createArrClient>,
  mediaCache: MediaCache,
  releaseSearch: ReleaseSearchService,
  mediaAttribution: MediaAttributionStore,
  addedBy: MediaAddedBy,
  input: CreateMovieRequest,
  lookup: ServarrMovieResource[],
  library: ServarrMovieResource[],
  profiles: ServarrQualityProfile[],
  folders: ServarrRootFolder[],
): Promise<CreateRequestResponse> {
  const tmdbId = input.tmdbId;
  const imdbId = input.imdbId;
  const resource = lookup.find((movie) =>
    tmdbId !== undefined
      ? movie.tmdbId === tmdbId
      : imdbId !== undefined && matchesImdbId(movie.imdbId, imdbId),
  );
  if (!resource) {
    throw new ApiError(404, "not_found", "Movie not found upstream");
  }

  const resolvedTmdbId = tmdbId ?? resource.tmdbId;
  const existing = library.find(
    (movie) =>
      (resolvedTmdbId !== undefined && movie.tmdbId === resolvedTmdbId) ||
      (imdbId !== undefined && matchesImdbId(movie.imdbId, imdbId)),
  );
  if (existing) {
    const entry = movieMetadataEntry(existing);
    if (entry) {
      await mediaCache.putMovie(entry);
    }
    return {
      status: "already_exists",
      service: "radarr",
      title: existing.title ?? resource.title ?? "Unknown title",
      year: existing.year ?? resource.year,
      id: existing.id,
    };
  }

  const resolved = resolveOptions(profiles, folders, input.options);
  const { id: _ignored, ...metadata } = resource;
  const added = await client.addMovie({
    ...metadata,
    qualityProfileId: resolved.qualityProfileId,
    rootFolderPath: resolved.rootFolderPath,
    monitored: false,
    minimumAvailability: "released",
    addOptions: { searchForMovie: false },
  });

  const entry = movieMetadataEntry(added) ?? movieMetadataEntry(resource);
  if (entry) {
    await mediaCache.putMovie(entry);
  }
  await mediaAttribution.record(
    { kind: "movie", tmdbId: entry?.tmdbId ?? resource.tmdbId },
    addedBy,
  );
  if (added.id !== undefined) {
    void releaseSearch.warmMovie(added.id);
  }

  const mediaTitle = added.title ?? resource.title ?? "Unknown title";
  return {
    status: "added",
    service: "radarr",
    title: mediaTitle,
    year: added.year ?? resource.year,
    id: added.id,
    searching: added.id !== undefined,
  };
}

async function addSeriesRequest(
  client: ReturnType<typeof createArrClient>,
  mediaCache: MediaCache,
  releaseSearch: ReleaseSearchService,
  mediaAttribution: MediaAttributionStore,
  addedBy: MediaAddedBy,
  input: CreateSeriesRequest,
  lookup: ServarrSeriesResource[],
  library: ServarrSeriesResource[],
  profiles: ServarrQualityProfile[],
  folders: ServarrRootFolder[],
): Promise<CreateRequestResponse> {
  const tvdbId = input.tvdbId;
  const imdbId = input.imdbId;
  const resource = lookup.find((series) =>
    tvdbId !== undefined
      ? series.tvdbId === tvdbId
      : imdbId !== undefined && matchesImdbId(series.imdbId, imdbId),
  );
  if (!resource) {
    throw new ApiError(404, "not_found", "Series not found upstream");
  }

  const resolvedTvdbId = tvdbId ?? resource.tvdbId;
  const existing = library.find(
    (series) =>
      (resolvedTvdbId !== undefined && series.tvdbId === resolvedTvdbId) ||
      (imdbId !== undefined && matchesImdbId(series.imdbId, imdbId)),
  );
  if (existing) {
    const entry = seriesMetadataEntry(existing);
    if (entry) {
      await mediaCache.putSeries(entry);
      if (existing.id !== undefined) {
        void releaseSearch.warmSeries(existing.id, entry.seasons);
      }
    }
    return {
      status: "already_exists",
      service: "sonarr",
      title: existing.title ?? resource.title ?? "Unknown title",
      year: existing.year ?? resource.year,
      id: existing.id,
    };
  }

  const resolved = resolveOptions(profiles, folders, input.options);
  const seasons = (resource.seasons ?? []).map((season) => ({
    ...season,
    monitored: false,
  }));
  const { id: _ignored, ...metadata } = resource;
  const added = await client.addSeries({
    ...metadata,
    qualityProfileId: resolved.qualityProfileId,
    rootFolderPath: resolved.rootFolderPath,
    monitored: false,
    seasonFolder: true,
    seasons,
    addOptions: {
      monitor: "none",
      searchForMissingEpisodes: false,
    },
  });

  const entry = seriesMetadataEntry({
    ...resource,
    ...added,
    id: added.id,
    seasons: mergeSeriesSeasons(added.seasons, resource.seasons),
  });
  if (entry) {
    await mediaCache.putSeries(entry);
    if (added.id !== undefined) {
      // Prefetch every regular season now so opening a season later does not
      // have to wait for a fresh Prowlarr search.
      void releaseSearch.warmSeries(added.id, entry.seasons);
    }
  }
  await mediaAttribution.record(
    {
      kind: "series",
      tvdbId: added.tvdbId ?? resource.tvdbId,
      tmdbId: entry?.tmdbId ?? resource.tmdbId,
    },
    addedBy,
  );

  const mediaTitle = added.title ?? resource.title ?? "Unknown title";
  return {
    status: "added",
    service: "sonarr",
    title: mediaTitle,
    year: added.year ?? resource.year,
    id: added.id,
    searching: added.id !== undefined,
  };
}


function mergeSeriesSeasons(
  added: ServarrSeriesResource["seasons"],
  lookup: ServarrSeriesResource["seasons"],
): ServarrSeriesResource["seasons"] {
  const byNumber = new Map<number, NonNullable<ServarrSeriesResource["seasons"]>[number]>();
  for (const season of [...(lookup ?? []), ...(added ?? [])]) {
    if (Number.isInteger(season.seasonNumber)) {
      byNumber.set(season.seasonNumber, season);
    }
  }
  return [...byNumber.values()].sort(
    (left, right) => left.seasonNumber - right.seasonNumber,
  );
}

interface ResolvedOptions {
  qualityProfileId: number;
  rootFolderPath: string;
}

function resolveOptions(
  profiles: ServarrQualityProfile[],
  folders: ServarrRootFolder[],
  options: RequestOptionsInput | undefined,
): ResolvedOptions {
  const defaultProfile = pickDefaultQualityProfile(profiles);
  const qualityProfileId = options?.qualityProfileId ?? defaultProfile?.id;
  if (
    qualityProfileId === undefined ||
    !profiles.some((profile) => profile.id === qualityProfileId)
  ) {
    throw new ApiError(400, "invalid_quality_profile", "Choose an available quality profile");
  }

  const defaultFolder = pickDefaultRootFolder(folders);
  const rootFolderPath = options?.rootFolderPath ?? defaultFolder?.path;
  const folder = folders.find((entry) => entry.path === rootFolderPath);
  if (!folder) {
    throw new ApiError(400, "invalid_root_folder", "Choose an available root folder");
  }
  if (!folder.accessible) {
    throw new ApiError(
      400,
      "root_folder_inaccessible",
      `Root folder is not accessible: ${folder.path}`,
    );
  }

  return {
    qualityProfileId,
    rootFolderPath: folder.path,
  };
}

function matchesImdbId(left: string | undefined, right: string): boolean {
  return left?.toLowerCase() === right.toLowerCase();
}
