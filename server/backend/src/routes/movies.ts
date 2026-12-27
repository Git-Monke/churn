import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";

import type { AppConfig } from "../config.js";
import { movieMetadata } from "../activity.js";
import { requireAuth, type AuthContext } from "../auth.js";
import { ApiError, isUnauthorized, isUpstreamNotFound, UpstreamError } from "../errors.js";
import {
  directGrabError,
  grabTorrentDirect,
  type DirectGrabOptions,
} from "../direct-grab.js";
import type { DiskShareService } from "../disk-shares.js";
import {
  claimMediaAttribution,
  type MediaAttributionStore,
} from "../media-attribution.js";
import {
  createLiveDownloadStore,
  movieLiveDownload,
  type MovieDownloadIdentity,
} from "../live-downloads.js";
import {
  isActiveTorrent,
  matchMovieTorrents,
} from "../qbittorrent-activity.js";
import type { ReleaseSearchService } from "../release-search.js";
import type { ReleaseBlacklist } from "../release-blacklist.js";
import { requestedMovieItem } from "../routes/requested.js";
import { ArrIdParam, ErrorResponse, JellyfinIdParam, ref, stringEnum } from "../schemas/common.js";
import {
  CancelMovieDownloadResponse,
  MovieDetailResponse,
  MovieDownloadResponse,
} from "../schemas/movies.js";
import {
  CachedReleasesResponse,
  GrabMovieReleaseRequest,
  GrabShowReleaseResponse,
} from "../schemas/releases.js";
import { createJellyfinClient, type JellyfinItem } from "../upstream/jellyfin.js";
import { createQbittorrentClient } from "../upstream/qbittorrent.js";
import {
  createArrClient,
  type ServarrMovieResource,
  type ServarrQueueRecord,
} from "../upstream/servarr.js";
import { errorMessage, stateForError } from "../upstream/states.js";

const MovieParams = Type.Object({
  source: stringEnum(["jellyfin", "radarr"]),
  // A Jellyfin item id or a Radarr number, depending on `source`.
  id: JellyfinIdParam,
});

const RadarrParams = Type.Object({ id: ArrIdParam });

export function registerMovieRoutes(
  app: FastifyInstance,
  config: AppConfig,
  releaseSearch: ReleaseSearchService,
  diskShares: DiskShareService,
  attribution: MediaAttributionStore,
  blacklist: ReleaseBlacklist,
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const downloads = createLiveDownloadStore();

  api.get(
    "/api/library/movies/:source/:id",
    {
      schema: {
        operationId: "getMovie",
        tags: ["movies"],
        summary: "Get a movie",
        params: MovieParams,
        response: {
          200: ref(MovieDetailResponse),
          default: ref(ErrorResponse),
        },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const { source } = request.params;
      const detail =
        source === "jellyfin"
          ? await loadJellyfinMovie(
              config,
              request.params.id,
              requireAuth(request),
            )
          : await loadRadarrMovie(config, parseMovieId(request.params.id));
      if (detail.state === "ok") {
        downloads.rememberMovie(movieCacheKey(source, request.params.id), {
          title: detail.movie.title,
          ...(detail.movie.year !== undefined ? { year: detail.movie.year } : {}),
          ...(detail.radarrId !== undefined ? { radarrId: detail.radarrId } : {}),
          // A jellyfin-sourced page always has its item; a radarr-sourced page
          // has one once the lookup above found it. While indexed is false a
          // finished torrent stays visible as "importing" instead of hiding.
          indexed: detail.jellyfinId !== undefined,
        });
      }
      return detail;
    },
  );

  api.get(
    "/api/library/movies/:source/:id/download",
    {
      schema: {
        operationId: "getMovieDownload",
        tags: ["movies"],
        summary: "Get live download progress",
        description: "Call getMovie first; until then `ready` is false.",
        params: MovieParams,
        response: {
          200: ref(MovieDownloadResponse),
          default: ref(ErrorResponse),
        },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const { source } = request.params;
      const identity = downloads.movie(movieCacheKey(source, request.params.id));
      if (!identity) {
        return {
          checkedAt: new Date().toISOString(),
          ready: false,
        } satisfies MovieDownloadResponse;
      }
      const download = await movieLiveDownload(config, identity);
      return {
        checkedAt: new Date().toISOString(),
        ready: true,
        ...(download ? { download } : {}),
      } satisfies MovieDownloadResponse;
    },
  );

  api.delete(
    "/api/library/movies/:source/:id/download",
    {
      schema: {
        operationId: "cancelMovieDownload",
        tags: ["movies"],
        summary: "Cancel an active download",
        params: MovieParams,
        response: {
          200: ref(CancelMovieDownloadResponse),
          default: ref(ErrorResponse),
        },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const { source } = request.params;
      const detail =
        source === "jellyfin"
          ? await loadJellyfinMovie(
              config,
              request.params.id,
              requireAuth(request),
            )
          : await loadRadarrMovie(config, parseMovieId(request.params.id));
      if (detail.state !== "ok" || !detail.movie.title) {
        throw new ApiError(
          503,
          "movie_unavailable",
          detail.detail ?? "Could not load this movie to cancel its download",
        );
      }
      return cancelMovieDownload(
        config,
        detail.movie.title,
        detail.movie.year,
        detail.radarrId,
      );
    },
  );

  api.get(
    "/api/library/movies/:id/releases",
    {
      schema: {
        operationId: "getMovieReleases",
        tags: ["releases"],
        summary: "Search for releases of a movie",
        params: RadarrParams,
        response: {
          200: ref(CachedReleasesResponse),
          default: ref(ErrorResponse),
        },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const movieId = Number(request.params.id);
      return releaseSearch.getMovie(movieId);
    },
  );

  api.post(
    "/api/library/movies/:id/releases/refresh",
    {
      schema: {
        operationId: "refreshMovieReleases",
        tags: ["releases"],
        summary: "Start a fresh search for a movie",
        params: RadarrParams,
        response: {
          200: ref(CachedReleasesResponse),
          default: ref(ErrorResponse),
        },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const movieId = Number(request.params.id);
      return releaseSearch.refreshMovie(movieId);
    },
  );

  api.post(
    "/api/library/movies/:id/releases/grab",
    {
      schema: {
        operationId: "grabMovieRelease",
        tags: ["releases"],
        summary: "Download a release of a movie",
        params: RadarrParams,
        body: ref(GrabMovieReleaseRequest),
        response: {
          200: ref(GrabShowReleaseResponse),
          default: ref(ErrorResponse),
        },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const auth = requireAuth(request);
      const movieId = Number(request.params.id);
      return grabMovieRelease(
        config,
        releaseSearch,
        movieId,
        request.body,
        { actor: auth.user, quota: diskShares, blacklist },
        attribution,
      );
    },
  );
}

async function loadRadarrMovie(
  config: AppConfig,
  movieId: number,
): Promise<MovieDetailResponse> {
  const service = config.services.radarr;
  if (!service.apiKey) {
    return {
      source: "radarr",
      state: "unconfigured",
      detail: "Set RADARR_API_KEY or keep server/config/radarr/config.xml",
      movie: { title: "" },
    };
  }

  const client = createArrClient("radarr", service, config.requestTimeoutMs);
  try {
    const movie = await client.getMovie(movieId);
    // Completed torrents are reported as "importing" until Jellyfin lists the
    // movie, so ask for them here and let the Jellyfin lookup decide.
    let download = await loadMovieDownload(config, movie, false);
    // Radarr sets hasFile only after it moves the file into the library, while
    // a finished torrent already exists. Either signal means Jellyfin may not
    // have indexed the movie yet.
    let jellyfinId: string | undefined;
    let imported: boolean | undefined;
    if (movie.hasFile === true || download !== undefined) {
      const item = await findJellyfinMovieByTmdb(config, movie.tmdbId);
      if (item?.Id) {
        jellyfinId = item.Id;
        if (download?.status === "importing") {
          download = undefined;
        }
      } else if (movie.hasFile === true && config.services.jellyfin.apiKey) {
        imported = true;
      }
    }
    return {
      source: "radarr",
      state: "ok",
      movie: movieDetailFromResource(movie),
      radarrId: movieId,
      ...(jellyfinId ? { jellyfinId } : {}),
      ...(imported ? { imported } : {}),
      ...(download ? { download } : {}),
    };
  } catch (error) {
    if (isUpstreamNotFound(error)) {
      throw new ApiError(404, "movie_not_found", "Movie not found");
    }
    return {
      source: "radarr",
      state: stateForError(error),
      detail: errorMessage(error),
      movie: { title: "" },
    };
  }
}

async function loadJellyfinMovie(
  config: AppConfig,
  itemId: string,
  auth: AuthContext,
): Promise<MovieDetailResponse> {
  const service = config.services.jellyfin;
  if (!service.apiKey) {
    return {
      source: "jellyfin",
      state: "unconfigured",
      detail: "Set JELLYFIN_API_KEY in server/.env",
      movie: { title: "" },
    };
  }

  const client = createJellyfinClient(service, config.requestTimeoutMs, auth.accessToken, {
      deviceId: auth.deviceId,
    });
  let item: JellyfinItem;
  try {
    item = await client.getItem(itemId);
  } catch (error) {
    if (isUnauthorized(error)) {
      auth.destroySession();
      throw new ApiError(401, "session_expired", "Your Jellyfin session expired. Sign in again.");
    }
    if (error instanceof UpstreamError && (error.status === 400 || error.status === 404)) {
      throw new ApiError(404, "movie_not_found", "Movie not found");
    }
    return {
      source: "jellyfin",
      state: stateForError(error),
      detail: errorMessage(error),
      movie: { title: "" },
    };
  }

  if (item.Type !== "Movie") {
    throw new ApiError(404, "movie_not_found", "Item is not a movie");
  }

  const tmdbId = providerNumber(item, "tmdb");
  let radarrMovie: ServarrMovieResource | undefined;
  let radarrDetail: string | undefined;
  const radarrService = config.services.radarr;
  if (!radarrService.apiKey || tmdbId === undefined) {
    radarrDetail =
      tmdbId === undefined
        ? "This movie has no TMDB id; release search is unavailable."
        : "Radarr API key is not configured; release search is unavailable.";
  } else {
    const radarrClient = createArrClient("radarr", radarrService, config.requestTimeoutMs);
    try {
      const movies = await radarrClient.listMovies();
      radarrMovie = movies.find((movie) => movie.tmdbId === tmdbId);
    } catch (error) {
      radarrDetail = `Could not match this movie in Radarr: ${errorMessage(error)}`;
    }
  }

  const imageTag = item.ImageTags?.Primary;
  const metadata = radarrMovie ? movieMetadata(radarrMovie) : undefined;
  const network =
    metadata?.network ??
    item.Studios?.map((studio) => studio.Name?.trim()).find(Boolean);
  const movie = {
    title: item.Name?.trim() || metadata?.title || "Unknown movie",
    ...(item.ProductionYear ?? metadata?.year
      ? { year: item.ProductionYear ?? metadata?.year }
      : {}),
    ...(item.Overview ?? metadata?.overview
      ? { overview: item.Overview ?? metadata?.overview }
      : {}),
    ...(network ? { network } : {}),
    ...(item.CommunityRating ?? metadata?.rating
      ? { rating: item.CommunityRating ?? metadata?.rating }
      : {}),
    ...(metadata?.runtimeMinutes ? { runtimeMinutes: metadata.runtimeMinutes } : {}),
    imageUrl: imageTag
      ? `/api/library/images/${encodeURIComponent(item.Id ?? "")}?tag=${encodeURIComponent(imageTag)}`
      : metadata?.imageUrl ?? "",
    ...(tmdbId !== undefined ? { tmdbId } : {}),
    ...(providerString(item, "imdb")
      ? { imdbId: providerString(item, "imdb") }
      : metadata?.imdbId
        ? { imdbId: metadata.imdbId }
        : {}),
  };

  const download = await loadMovieDownload(
    config,
    radarrMovie ?? {
      title: movie.title,
      year: movie.year,
      ...(tmdbId !== undefined ? { tmdbId } : {}),
    },
  );
  return {
    source: "jellyfin",
    state: "ok",
    ...(radarrDetail ? { detail: radarrDetail } : {}),
    movie,
    ...(item.Id ? { jellyfinId: item.Id } : {}),
    ...(radarrMovie?.id !== undefined ? { radarrId: radarrMovie.id } : {}),
    ...(download ? { download } : {}),
  };
}

function movieDetailFromResource(movie: ServarrMovieResource) {
  const metadata = movieMetadata(movie);
  return {
    title: metadata.title?.trim() || "Unknown movie",
    ...(metadata.year !== undefined ? { year: metadata.year } : {}),
    ...(metadata.overview !== undefined ? { overview: metadata.overview } : {}),
    ...(metadata.network !== undefined ? { network: metadata.network } : {}),
    ...(metadata.rating !== undefined ? { rating: metadata.rating } : {}),
    ...(metadata.runtimeMinutes !== undefined ? { runtimeMinutes: metadata.runtimeMinutes } : {}),
    ...(metadata.imageUrl !== undefined ? { imageUrl: metadata.imageUrl } : {}),
    ...(metadata.tmdbId !== undefined ? { tmdbId: metadata.tmdbId } : {}),
    ...(metadata.imdbId !== undefined ? { imdbId: metadata.imdbId } : {}),
  };
}

/**
 * Find the Jellyfin movie item matching a Radarr movie by tmdb id. Jellyfin's
 * `AnyProviderIdEquals` filter is unreliable, so churn matches provider ids
 * itself — the same approach the library page and isDirectDownloadIndexed use.
 * Jellyfin being unreachable reads as "not indexed"; the next detail poll
 * corrects the picture.
 */
async function findJellyfinMovieByTmdb(
  config: AppConfig,
  tmdbId: number | undefined,
): Promise<JellyfinItem | undefined> {
  if (tmdbId === undefined || !config.services.jellyfin.apiKey) {
    return undefined;
  }
  try {
    const client = createJellyfinClient(config.services.jellyfin, config.requestTimeoutMs);
    const items = await client.listItemsByType("Movie");
    return items.find((item) => parseProviderId(item.ProviderIds?.Tmdb) === tmdbId);
  } catch {
    return undefined;
  }
}

function parseProviderId(value: string | undefined): number | undefined {
  if (!value || !/^\d{1,12}$/.test(value)) {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

/** Best-effort live download state; a qBittorrent outage must not hide the movie. */
async function loadMovieDownload(
  config: AppConfig,
  movie: ServarrMovieResource,
  indexed?: boolean,
) {
  if (!config.qbittorrent.apiKey) {
    return undefined;
  }
  const title = movie.title?.trim();
  if (!title) {
    return undefined;
  }
  const identity: MovieDownloadIdentity = {
    title,
    ...(movie.year !== undefined ? { year: movie.year } : {}),
    ...(movie.id !== undefined ? { radarrId: movie.id } : {}),
    ...(indexed !== undefined ? { indexed } : {}),
  };
  try {
    return await movieLiveDownload(config, identity);
  } catch {
    return undefined;
  }
}

async function cancelMovieDownload(
  config: AppConfig,
  title: string,
  year: number | undefined,
  radarrId: number | undefined,
): Promise<CancelMovieDownloadResponse> {
  let queueRemoved = 0;

  // Radarr still owns the queue record until the import completes. Remove that
  // first so Radarr does not immediately re-add a torrent we remove below.
  if (radarrId !== undefined && config.services.radarr.apiKey) {
    const client = createArrClient(
      "radarr",
      config.services.radarr,
      config.requestTimeoutMs,
    );
    let records: ServarrQueueRecord[] = [];
    try {
      records = (await client.getQueue()).filter(
        (record) => record.movieId === radarrId && record.id !== undefined,
      );
    } catch {
      // The qBittorrent fallback can still cancel a direct download.
    }
    await Promise.all(
      records.map(async (record) => {
        try {
          await client.removeQueueRecord(record.id as number, {
            blocklist: true,
            skipRedownload: true,
          });
        } catch (error) {
          if (!isUpstreamNotFound(error)) {
            throw error;
          }
        }
      }),
    );
    queueRemoved = records.length;
  }

  let downloadClientRemoved = 0;
  try {
    downloadClientRemoved = await cancelMovieTorrents(config, title, year, radarrId);
  } catch (error) {
    // Radarr already removed the download; a qBittorrent hiccup must not turn
    // that success into a failed cancel.
    if (queueRemoved === 0) {
      throw error;
    }
  }
  if (queueRemoved === 0 && downloadClientRemoved === 0) {
    throw new ApiError(
      404,
      "download_not_found",
      "This movie has no active download to cancel",
    );
  }

  return {
    status: "cancelled",
    service: "radarr",
    queueRemoved,
    ...(downloadClientRemoved > 0 ? { downloadClientRemoved } : {}),
  };
}

/** Cancel direct/untracked downloads, matching the movie title and year. */
async function cancelMovieTorrents(
  config: AppConfig,
  title: string,
  year: number | undefined,
  radarrId: number | undefined,
): Promise<number> {
  if (!config.qbittorrent.apiKey) {
    return 0;
  }
  const client = createQbittorrentClient(
    config.qbittorrent,
    Math.min(config.requestTimeoutMs, 2_000),
  );
  const torrents = await client.getTorrents();
  const matched = matchMovieTorrents(torrents, title, year, radarrId).filter(
    isActiveTorrent,
  );
  const hashes = [
    ...new Set(
      matched
        .map((torrent) => torrent.hash ?? torrent.infohash_v1 ?? torrent.infohash_v2)
        .filter((hash): hash is string => Boolean(hash?.trim())),
    ),
  ];
  let removed = 0;
  await Promise.all(
    hashes.map(async (hash) => {
      try {
        await client.removeTorrent(hash, false);
        removed += 1;
      } catch {
        // Report only torrents qBittorrent confirmed it removed.
      }
    }),
  );
  return removed;
}

async function grabMovieRelease(
  config: AppConfig,
  releaseSearch: ReleaseSearchService,
  movieId: number,
  input: { releaseId: string },
  options: DirectGrabOptions,
  attribution: MediaAttributionStore,
): Promise<GrabShowReleaseResponse> {
  const found = await releaseSearch.findRelease({ kind: "movie", movieId }, input.releaseId);
  if (!found) {
    throw new ApiError(
      404,
      "release_not_found",
      "That release is no longer in the search results; search again",
    );
  }

  try {
    const result = await grabTorrentDirect(
      config,
      found.release,
      {
        kind: "movie",
        arrId: movieId,
        title: found.media.title || found.release.title,
        ...(found.media.year !== undefined ? { year: found.media.year } : {}),
      },
      options,
    );
    if (options.actor) {
      await claimMediaAttribution(
        attribution,
        { kind: "movie", tmdbId: found.media.tmdbId },
        options.actor,
      );
    }
    return { status: "grabbed", title: result.title };
  } catch (error) {
    throw directGrabError(error);
  }
}


function movieCacheKey(source: "jellyfin" | "radarr", id: string): string {
  return `${source}:${source === "jellyfin" ? id : String(parseMovieId(id))}`;
}

/** Routes that accept either source can only check a Radarr id here. */
function parseMovieId(value: string): number {
  const id = /^\d{1,10}$/.test(value) ? Number(value) : 0;
  if (id < 1) {
    throw new ApiError(400, "invalid_request", "id must be a positive integer for radarr");
  }
  return id;
}

function providerNumber(item: JellyfinItem, key: string): number | undefined {
  const value = providerString(item, key);
  if (value === undefined) {
    return undefined;
  }
  const number = Number.parseInt(value, 10);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

function providerString(item: JellyfinItem, key: string): string | undefined {
  const entry = Object.entries(item.ProviderIds ?? {}).find(
    ([providerKey]) => providerKey.toLowerCase() === key.toLowerCase(),
  );
  return entry?.[1]?.trim() || undefined;
}
