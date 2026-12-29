import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";

import type { AppConfig, ServiceConfig } from "../config.js";
import { movieMetadata, seriesMetadata } from "../activity.js";
import { latestAddedAt } from "../added-at.js";
import { ApiError, isUpstreamNotFound } from "../errors.js";
import { refreshJellyfinLibrary } from "../library-scan.js";
import {
  type MediaAttributionStore,
  type MediaIdentity,
} from "../media-attribution.js";
import {
  movieMetadataEntry,
  seriesMetadataEntry,
  type MediaCache,
} from "../media-cache.js";
import type { ReleaseSearchService } from "../release-search.js";
import { ArrIdParam, ErrorResponse, ref, stringEnum } from "../schemas/common.js";
import {
  CancelLibraryItemResponse,
  RequestedLibraryResponse,
  type RequestedLibraryItem,
  type RequestedLibraryServiceState,
} from "../schemas/library.js";
import { isMovieAvailable, isSeriesAvailable } from "../search.js";
import { movieTitleMatches } from "../qbittorrent-activity.js";
import { isTaggedForSeries, tokenize, torrentBelongsToShow } from "../qbittorrent-show.js";
import { createQbittorrentClient } from "../upstream/qbittorrent.js";
import { createJellyfinClient, mapJellyfinItem } from "../upstream/jellyfin.js";
import {
  createArrClient,
  type ArrClient,
  type ArrServiceId,
  type ServarrMovieResource,
  type ServarrSeriesResource,
} from "../upstream/servarr.js";
import { errorMessage, stateForError } from "../upstream/states.js";

interface ServiceRequestedLibrary {
  items: RequestedLibraryItem[];
  status: RequestedLibraryServiceState;
}

export function registerRequestedLibraryRoutes(
  app: FastifyInstance,
  config: AppConfig,
  mediaCache: MediaCache,
  releaseSearch: ReleaseSearchService,
  mediaAttribution: MediaAttributionStore,
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const refreshAgain = delayedLibraryRefresh(app, config);

  api.get("/api/library/requested", {
    schema: {
      operationId: "getRequestedLibrary",
      tags: ["library"],
      summary: "List titles tracked by Sonarr and Radarr",
      response: {
        200: ref(RequestedLibraryResponse),
        default: ref(ErrorResponse),
      },
    },
  }, async (_request, reply) => {
    reply.header("cache-control", "no-store");
    const [sonarr, radarr] = await Promise.all([
      loadRequestedLibrary(
        "sonarr",
        config.services.sonarr,
        config.requestTimeoutMs,
        mediaCache,
        mediaAttribution,
      ),
      loadRequestedLibrary(
        "radarr",
        config.services.radarr,
        config.requestTimeoutMs,
        mediaCache,
        mediaAttribution,
      ),
    ]);
    const items = [...sonarr.items, ...radarr.items];

    const response: RequestedLibraryResponse = {
      checkedAt: new Date().toISOString(),
      services: [sonarr.status, radarr.status],
      items,
      total: items.length,
    };
    return response;
  });

  api.delete(
    "/api/library/requested/:service/:id",
    {
      schema: {
        operationId: "deleteRequestedTitle",
        tags: ["library"],
        summary: "Delete a tracked title, its downloads and its files",
        params: Type.Object({ service: stringEnum(["sonarr", "radarr"]), id: ArrIdParam }),
        response: {
          200: ref(CancelLibraryItemResponse),
          default: ref(ErrorResponse),
        },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const { service, id } = request.params;
      return cancelRequestedTitle(config, service, Number(id), releaseSearch, mediaAttribution, refreshAgain);
    },
  );
}

export async function cancelRequestedTitle(
  config: AppConfig,
  service: ArrServiceId,
  id: number,
  releaseSearch: ReleaseSearchService,
  mediaAttribution: MediaAttributionStore,
  refreshAgain: () => void,
): Promise<CancelLibraryItemResponse> {
  const serviceConfig = config.services[service];
  if (!serviceConfig.apiKey) {
    throw new ApiError(
      503,
      `${service}_unconfigured`,
      `Set ${service.toUpperCase()}_API_KEY or keep server/config/${service}/config.xml`,
    );
  }

  const client = createArrClient(service, serviceConfig, config.requestTimeoutMs);
  const [qbittorrentHashes, identity] = await Promise.all([
    findQbittorrentHashes(config, client, service, id).catch(() => [] as string[]),
    loadArrIdentity(client, service, id).catch(() => undefined),
  ]);

  // Remove qBittorrent torrents before any queue, Jellyfin or arr file deletion
  // so qBittorrent closes its open file handles and deletes torrent files
  // itself. On FUSE/NTFS an unlinked file that still has open handles becomes a
  // .fuse_hidden entry that blocks folder removal, and churn-direct torrents
  // save into library folders without appearing in the arr queue.
  await removeQbittorrentTorrents(config, qbittorrentHashes);

  const queue = await client.getQueue();
  const records = queue.filter((record) =>
    service === "sonarr" ? record.seriesId === id : record.movieId === id,
  );

  // A season pack can produce several queue records for one download. Removing
  // one can already remove its siblings, so a 404 for the rest is expected.
  await Promise.all(
    records.map(async (record) => {
      if (record.id === undefined) {
        return;
      }
      try {
        await client.removeQueueRecord(record.id);
      } catch (error) {
        if (!isUpstreamNotFound(error)) {
          throw error;
        }
      }
    }),
  );

  if (identity) {
    try {
      await deleteJellyfinTitle(config, identity.kind, identity.title, identity.year, {
        tmdbId: identity.tmdbId,
        tvdbId: identity.tvdbId,
      });
    } catch {
      // Jellyfin cleanup is best effort; the arr delete must still run.
    }
  }

  try {
    if (service === "sonarr") {
      await client.deleteSeries(id);
    } else {
      await client.deleteMovie(id);
    }
  } catch (error) {
    // A 404 means the arr already removed it; still clear attribution below.
    if (!isUpstreamNotFound(error)) {
      throw error;
    }
  }

  if (identity) {
    await mediaAttribution.remove(identity);
  }

  if (service === "sonarr") {
    await releaseSearch.invalidateSeries(id);
  } else {
    await releaseSearch.invalidateMovie(id);
  }

  // Jellyfin scans best-effort; a failure must not make the cancel look failed.
  try {
    await refreshJellyfinLibrary(config);
  } catch {
    // The arr delete already succeeded; Jellyfin will notice on its next scan.
  }
  refreshAgain();

  return {
    status: "cancelled",
    service,
    kind: service === "sonarr" ? "series" : "movie",
    id,
    queueRemoved: records.filter((record) => record.id !== undefined).length,
  };
}


export interface ArrTitleMatch {
  service: "sonarr" | "radarr";
  kind: "movie" | "series";
  arrId: number;
}

/**
 * Match a Jellyfin item to an arr title when provider ids are missing or
 * differ. Provider ids win; otherwise require the same normalized title and a
 * compatible year so a remake or a different show is never deleted by accident.
 */
export async function findArrTitleMatch(
  config: AppConfig,
  kind: "movie" | "series",
  title: string,
  year: number | undefined,
  providerIds: { tmdbId?: number; tvdbId?: number } = {},
): Promise<ArrTitleMatch | undefined> {
  const serviceName = kind === "movie" ? "radarr" : "sonarr";
  const service = config.services[serviceName];
  if (!service.apiKey) {
    return undefined;
  }

  const client = createArrClient(serviceName, service, config.requestTimeoutMs);
  const items =
    kind === "movie"
      ? (await client.listMovies())
          .map(requestedMovieItem)
          .filter((item): item is RequestedLibraryItem => item !== null)
      : (await client.listSeries())
          .map(requestedSeriesItem)
          .filter((item): item is RequestedLibraryItem => item !== null);

  const providerMatches = items.filter((item) =>
    kind === "movie"
      ? providerIds.tmdbId !== undefined && item.tmdbId === providerIds.tmdbId
      : providerIds.tvdbId !== undefined && item.tvdbId === providerIds.tvdbId,
  );
  if (providerMatches.length === 1) {
    const match = providerMatches[0]!;
    return { service: match.service, kind: match.kind, arrId: match.arrId };
  }
  if (providerMatches.length > 1) {
    throw new ApiError(
      409,
      "ambiguous_arr_title",
      "More than one Sonarr/Radarr title matches this Jellyfin item",
    );
  }

  const titleMatches = items.filter((item) => {
    if (normalizeTitle(item.title) !== normalizeTitle(title)) {
      return false;
    }
    if (year === undefined || item.year === undefined) {
      return true;
    }
    return kind === "series" ? Math.abs(item.year - year) <= 1 : item.year === year;
  });
  if (titleMatches.length > 1) {
    throw new ApiError(
      409,
      "ambiguous_arr_title",
      "More than one Sonarr/Radarr title matches this Jellyfin item",
    );
  }
  if (titleMatches.length === 0) {
    return undefined;
  }
  const match = titleMatches[0]!;
  return { service: match.service, kind: match.kind, arrId: match.arrId };
}

function normalizeTitle(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

async function findQbittorrentHashes(
  config: AppConfig,
  client: ArrClient,
  service: ArrServiceId,
  id: number,
): Promise<string[]> {
  if (!config.qbittorrent.apiKey) {
    return [];
  }

  const qbittorrent = createQbittorrentClient(
    config.qbittorrent,
    Math.min(config.requestTimeoutMs, 2_000),
  );
  const [torrents, resource] = await Promise.all([
    qbittorrent.getTorrents(),
    service === "sonarr" ? client.getSeries(id) : client.getMovie(id),
  ]);
  const title = resource.title?.trim();
  if (!title) {
    return [];
  }

  const matched =
    service === "sonarr"
      ? torrents.filter((torrent) => {
          const name = torrent.name?.trim();
          return (
            isTaggedForSeries(torrent, id) ||
            (name !== undefined && torrentBelongsToShow(name, tokenize(title)))
          );
        })
      : torrents.filter(
          (torrent) =>
            torrent.name !== undefined &&
            movieTitleMatches(
              torrent.name,
              title,
              (resource as ServarrMovieResource).year,
            ),
        );

  return [
    ...new Set(
      matched
        .map((torrent) => torrent.hash ?? torrent.infohash_v1 ?? torrent.infohash_v2)
        .filter((hash): hash is string => Boolean(hash?.trim())),
    ),
  ];
}

async function removeQbittorrentTorrents(
  config: AppConfig,
  hashes: string[],
): Promise<void> {
  if (!config.qbittorrent.apiKey || hashes.length === 0) {
    return;
  }
  const client = createQbittorrentClient(
    config.qbittorrent,
    Math.min(config.requestTimeoutMs, 2_000),
  );
  await Promise.all(
    hashes.map(async (hash) => {
      try {
        await client.removeTorrent(hash, true);
      } catch {
        // Best-effort: a stubborn torrent should not block the rest of cancel.
      }
    }),
  );
}


/** Best-effort qBittorrent cleanup for a title deleted outside the arr. */
export async function removeQbittorrentForTitle(
  config: AppConfig,
  kind: "movie" | "series",
  title: string,
  year: number | undefined,
): Promise<void> {
  if (!config.qbittorrent.apiKey) {
    return;
  }
  const client = createQbittorrentClient(
    config.qbittorrent,
    Math.min(config.requestTimeoutMs, 2_000),
  );
  let torrents;
  try {
    torrents = await client.getTorrents();
  } catch {
    return;
  }
  const matched =
    kind === "series"
      ? torrents.filter((torrent) => {
          const name = torrent.name?.trim();
          return name !== undefined && torrentBelongsToShow(name, tokenize(title));
        })
      : torrents.filter(
          (torrent) =>
            torrent.name !== undefined && movieTitleMatches(torrent.name, title, year),
        );
  const hashes = [
    ...new Set(
      matched
        .map((torrent) => torrent.hash ?? torrent.infohash_v1 ?? torrent.infohash_v2)
        .filter((hash): hash is string => Boolean(hash?.trim())),
    ),
  ];
  await Promise.all(
    hashes.map(async (hash) => {
      try {
        await client.removeTorrent(hash, true);
      } catch {
        // Best-effort: leave a stubborn torrent rather than failing the delete.
      }
    }),
  );
}

/**
 * Delete every Jellyfin copy of a title. Must run before the arr removes its
 * files: Jellyfin cannot always remove an item whose folder has vanished, which
 * leaves a ghost entry on the library page after deletion.
 */
export async function deleteJellyfinTitle(
  config: AppConfig,
  kind: "movie" | "series",
  title: string | undefined,
  year: number | undefined,
  providerIds: { tmdbId?: number; tvdbId?: number } = {},
  itemId?: string,
): Promise<void> {
  const service = config.services.jellyfin;
  if (!service.apiKey) {
    return;
  }

  const client = createJellyfinClient(service, config.requestTimeoutMs);
  const ids = new Set<string>();
  if (itemId) {
    ids.add(itemId);
  }

  try {
    const items = (await client.listItemsByType(kind === "movie" ? "Movie" : "Series"))
      .flatMap((item) => {
        const mapped = mapJellyfinItem(item);
        return mapped ? [mapped] : [];
      });
    const providerId = kind === "movie" ? providerIds.tmdbId : providerIds.tvdbId;
    const providerMatches =
      providerId === undefined
        ? []
        : items.filter((item) =>
            kind === "movie" ? item.tmdbId === providerId : item.tvdbId === providerId,
          );
    const matches =
      providerMatches.length > 0
        ? providerMatches
        : title === undefined
          ? []
          : items.filter((item) => {
              if (normalizeTitle(item.name) !== normalizeTitle(title)) {
                return false;
              }
              if (year === undefined || item.year === undefined) {
                return true;
              }
              return kind === "series"
                ? Math.abs(item.year - year) <= 1
                : item.year === year;
            });
    for (const item of matches) {
      ids.add(item.id);
    }
  } catch (error) {
    if (!itemId) {
      throw error;
    }
  }

  let firstError: unknown;
  for (const id of ids) {
    try {
      await client.deleteItem(id);
    } catch (error) {
      if (firstError === undefined) {
        firstError = error;
      }
    }
  }
  if (firstError !== undefined) {
    throw firstError;
  }
}

/** Jellyfin can miss files deleted midway through a scan; ask once more later. */
export function delayedLibraryRefresh(app: FastifyInstance, config: AppConfig): () => void {
  const timers = new Set<NodeJS.Timeout>();
  const running = new Set<Promise<void>>();
  app.addHook("onClose", async () => {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    await Promise.allSettled(running);
  });
  return () => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      const refresh = refreshJellyfinLibrary(config).catch(() => {});
      running.add(refresh);
      void refresh.finally(() => running.delete(refresh));
    }, 1_500);
    timers.add(timer);
    timer.unref?.();
  };
}

async function loadRequestedLibrary(
  id: ArrServiceId,
  service: ServiceConfig,
  timeoutMs: number,
  mediaCache: MediaCache,
  mediaAttribution: MediaAttributionStore,
): Promise<ServiceRequestedLibrary> {
  if (!service.apiKey) {
    return failedRequestedLibrary(id, "unconfigured", unconfiguredDetail(id));
  }

  const client = createArrClient(id, service, timeoutMs);
  try {
    if (id === "sonarr") {
      const series = await client.listSeries();
      await cacheSeriesMetadata(series, mediaCache);
      const items = series
        .map(requestedSeriesItem)
        .filter((item): item is RequestedLibraryItem => item !== null)
        .map((item) => attachRequestedAttribution(item, mediaAttribution));
      return { items, status: { id, state: "ok", count: items.length } };
    }

    const movies = await client.listMovies();
    await cacheMovieMetadata(movies, mediaCache);
    const items = movies
      .map(requestedMovieItem)
      .filter((item): item is RequestedLibraryItem => item !== null)
      .map((item) => attachRequestedAttribution(item, mediaAttribution));
    return { items, status: { id, state: "ok", count: items.length } };
  } catch (error) {
    return failedRequestedLibrary(id, stateForError(error), errorMessage(error));
  }
}

async function cacheSeriesMetadata(
  series: ServarrSeriesResource[],
  mediaCache: MediaCache,
): Promise<void> {
  await Promise.all(
    series.map(async (item) => {
      const entry = seriesMetadataEntry(item);
      if (entry && !(await mediaCache.getSeries(entry.id))) {
        await mediaCache.putSeries(entry);
      }
    }),
  ).catch(() => {
    // Metadata caching is best-effort; the library response is unaffected.
  });
}

async function cacheMovieMetadata(
  movies: ServarrMovieResource[],
  mediaCache: MediaCache,
): Promise<void> {
  await Promise.all(
    movies.map(async (item) => {
      const entry = movieMetadataEntry(item);
      if (entry && !(await mediaCache.getMovie(entry.id))) {
        await mediaCache.putMovie(entry);
      }
    }),
  ).catch(() => {
    // Metadata caching is best-effort; the library response is unaffected.
  });
}

export function requestedSeriesItem(series: ServarrSeriesResource): RequestedLibraryItem | null {
  const metadata = seriesMetadata(series);
  const title = metadata.title?.trim();
  if (!title || series.id === undefined) {
    return null;
  }

  return {
    key:
      metadata.tvdbId !== undefined
        ? `series:${metadata.tvdbId}`
        : `series:sonarr:${series.id}`,
    service: "sonarr",
    kind: "series",
    arrId: series.id,
    title,
    year: metadata.year,
    overview: metadata.overview,
    network: metadata.network,
    rating: metadata.rating,
    runtimeMinutes: metadata.runtimeMinutes,
    imageUrl: metadata.imageUrl,
    tmdbId: metadata.tmdbId,
    tvdbId: metadata.tvdbId,
    imdbId: metadata.imdbId,
    addedAt: latestAddedAt(series.added),
    available: isSeriesAvailable(series),
  };
}

export function requestedMovieItem(movie: ServarrMovieResource): RequestedLibraryItem | null {
  const metadata = movieMetadata(movie);
  const title = metadata.title?.trim();
  if (!title || movie.id === undefined) {
    return null;
  }

  return {
    key:
      metadata.tmdbId !== undefined
        ? `movie:${metadata.tmdbId}`
        : `movie:radarr:${movie.id}`,
    service: "radarr",
    kind: "movie",
    arrId: movie.id,
    title,
    year: metadata.year,
    overview: metadata.overview,
    network: metadata.network,
    rating: metadata.rating,
    runtimeMinutes: metadata.runtimeMinutes,
    imageUrl: metadata.imageUrl,
    tmdbId: metadata.tmdbId,
    imdbId: metadata.imdbId,
    addedAt: latestAddedAt(movie.added),
    available: isMovieAvailable(movie),
  };
}

function attachRequestedAttribution(
  item: RequestedLibraryItem,
  mediaAttribution: MediaAttributionStore,
): RequestedLibraryItem {
  const addedBy = mediaAttribution.get({
    kind: item.kind,
    tmdbId: item.tmdbId,
    tvdbId: item.tvdbId,
  });
  return addedBy ? { ...item, addedBy } : item;
}

async function loadArrIdentity(
  client: ArrClient,
  service: ArrServiceId,
  id: number,
): Promise<MediaIdentity & { title?: string; year?: number }> {
  if (service === "sonarr") {
    const metadata = seriesMetadata(await client.getSeries(id));
    return {
      kind: "series",
      tvdbId: metadata.tvdbId,
      tmdbId: metadata.tmdbId,
      title: metadata.title,
      year: metadata.year,
    };
  }
  const metadata = movieMetadata(await client.getMovie(id));
  return {
    kind: "movie",
    tmdbId: metadata.tmdbId,
    title: metadata.title,
    year: metadata.year,
  };
}

/**
 * Additions made directly in Sonarr/Radarr do not pass through churn's request
 * route, so reconcile missing release searches whenever the library is loaded.
 * Fully available titles need no chooser options; the cache methods deduplicate
 * searches and apply a cooldown to empty results.
 */
function failedRequestedLibrary(
  id: ArrServiceId,
  state: RequestedLibraryServiceState["state"],
  detail: string,
): ServiceRequestedLibrary {
  return { items: [], status: { id, state, detail, count: 0 } };
}

function unconfiguredDetail(id: ArrServiceId): string {
  return `API key not found; set ${id.toUpperCase()}_API_KEY or keep server/config/${id}/config.xml`;
}
