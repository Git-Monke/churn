import type { AppConfig } from "./config.js";
import { parseMediaDownloadTag } from "./direct-grab.js";
import {
  buildQbittorrentActivity,
  isActiveTorrent,
  movieTorrentActivity,
  type ActivityCatalog,
} from "./qbittorrent-activity.js";
import type { ActivityResponse, ActivityServiceState } from "./types.js";
import { errorMessage, stateForError } from "./upstream/states.js";
import {
  createArrClient,
  type ServarrMovieResource,
  type ServarrSeriesResource,
} from "./upstream/servarr.js";
import { createQbittorrentClient, type QbittorrentTorrent } from "./upstream/qbittorrent.js";

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export interface ActivityFeedOptions {
  now?: () => number;
  /** How long a whole activity snapshot is reused before re-reading qBittorrent. */
  snapshotTtlMs?: number;
  /** How long the Sonarr/Radarr catalog used for title matching is reused. */
  metadataTtlMs?: number;
}

export interface ActivityFeed {
  get(): Promise<ActivityResponse>;
}

/**
 * The UI polls this frequently, so requests need to be cheap. A snapshot cache
 * coalesces every browser tab into one qBittorrent refresh, and the catalog
 * cache keeps the per-title library lookups out of the hot path.
 */
const DEFAULT_SNAPSHOT_TTL_MS = 400;
const DEFAULT_METADATA_TTL_MS = 5 * 60_000;

export function createActivityFeed(
  config: AppConfig,
  options: ActivityFeedOptions = {},
): ActivityFeed {
  const now = options.now ?? Date.now;
  const snapshotTtlMs = options.snapshotTtlMs ?? DEFAULT_SNAPSHOT_TTL_MS;
  const catalogTtlMs = options.metadataTtlMs ?? DEFAULT_METADATA_TTL_MS;

  let snapshot: CacheEntry<ActivityResponse> | undefined;
  let inFlight: Promise<ActivityResponse> | undefined;
  let seriesCache: CacheEntry<ServarrSeriesResource[]> | undefined;
  let movieCache: CacheEntry<ServarrMovieResource[]> | undefined;
  /** Tagged movies a fresh catalog did not have either, e.g. deleted ones. */
  const missingMovieIds = new Set<number>();

  async function loadCatalog(): Promise<ActivityCatalog> {
    const [series, movies] = await Promise.all([
      loadCachedSeries(config, now, catalogTtlMs, () => seriesCache, (entry) => {
        seriesCache = entry;
      }),
      loadCachedMovies(config, now, catalogTtlMs, () => movieCache, (entry) => {
        movieCache = entry;
      }),
    ]);
    return { series, movies };
  }

  /**
   * A movie can be requested, downloaded and finished within the catalog's TTL.
   * Without it in the catalog its finished torrent is never reported as
   * importing, so a torrent tagged with an unknown movie reloads the catalog.
   * Ids that stay unknown are remembered, so each costs one extra request.
   */
  async function includeNewMovies(
    catalog: ActivityCatalog,
    torrents: QbittorrentTorrent[],
  ): Promise<ActivityCatalog> {
    const known = new Set(catalog.movies.map((movie) => movie.id));
    const unknown = torrents.flatMap((torrent) => {
      const link = parseMediaDownloadTag(torrent.tags);
      return link?.kind === "movie" &&
        !known.has(link.arrId) &&
        !missingMovieIds.has(link.arrId)
        ? [link.arrId]
        : [];
    });
    if (unknown.length === 0) {
      return catalog;
    }

    const before = movieCache;
    const movies = await loadCachedMovies(config, now, catalogTtlMs, () => undefined, (entry) => {
      movieCache = entry;
    });
    if (movieCache === before) {
      // Radarr is unavailable; keep what we have and retry on the next snapshot.
      return catalog;
    }
    for (const id of unknown) {
      if (!movies.some((movie) => movie.id === id)) {
        missingMovieIds.add(id);
      }
    }
    return { ...catalog, movies };
  }

  async function load(): Promise<ActivityResponse> {
    const [cachedCatalog, qbittorrent] = await Promise.all([
      loadCatalog(),
      loadQbittorrent(config),
    ]);
    const catalog = await includeNewMovies(cachedCatalog, qbittorrent.torrents);
    const items = buildQbittorrentActivity(qbittorrent.torrents, catalog);

    // A finished torrent whose Radarr movie still has no file is mid-import.
    // Leaving it out makes the library fall back to "Pick a version" even
    // though a release is already downloaded and being imported.
    for (const movie of catalog.movies) {
      if (movie.hasFile) {
        continue;
      }
      const importing = movieTorrentActivity(qbittorrent.torrents, movie, {
        now,
        indexed: false,
      });
      if (importing?.status === "importing") {
        items.push(importing);
      }
    }

    return {
      checkedAt: new Date(now()).toISOString(),
      services: [qbittorrent.status],
      items,
      total: items.length,
    };
  }

  return {
    get(): Promise<ActivityResponse> {
      if (snapshot && now() < snapshot.expiresAt) {
        return Promise.resolve(snapshot.value);
      }
      if (inFlight) {
        return inFlight;
      }
      inFlight = load()
        .then((response) => {
          snapshot = { value: response, expiresAt: now() + snapshotTtlMs };
          return response;
        })
        .finally(() => {
          inFlight = undefined;
        });
      return inFlight;
    },
  };
}

async function loadCachedSeries(
  config: AppConfig,
  now: () => number,
  ttlMs: number,
  getCache: () => CacheEntry<ServarrSeriesResource[]> | undefined,
  setCache: (entry: CacheEntry<ServarrSeriesResource[]>) => void,
): Promise<ServarrSeriesResource[]> {
  const cached = getCache();
  if (cached && now() < cached.expiresAt) {
    return cached.value;
  }
  const service = config.services.sonarr;
  if (!service.apiKey) {
    return [];
  }
  try {
    const client = createArrClient("sonarr", service, config.requestTimeoutMs);
    const value = await client.listSeries();
    setCache({ value, expiresAt: now() + ttlMs });
    return value;
  } catch {
    return [];
  }
}

async function loadCachedMovies(
  config: AppConfig,
  now: () => number,
  ttlMs: number,
  getCache: () => CacheEntry<ServarrMovieResource[]> | undefined,
  setCache: (entry: CacheEntry<ServarrMovieResource[]>) => void,
): Promise<ServarrMovieResource[]> {
  const cached = getCache();
  if (cached && now() < cached.expiresAt) {
    return cached.value;
  }
  const service = config.services.radarr;
  if (!service.apiKey) {
    return [];
  }
  try {
    const client = createArrClient("radarr", service, config.requestTimeoutMs);
    const value = await client.listMovies();
    setCache({ value, expiresAt: now() + ttlMs });
    return value;
  } catch {
    return [];
  }
}

async function loadQbittorrent(config: AppConfig): Promise<{
  torrents: Awaited<ReturnType<ReturnType<typeof createQbittorrentClient>["getTorrents"]>>;
  status: ActivityServiceState;
}> {
  if (!config.qbittorrent.apiKey) {
    return {
      torrents: [],
      status: {
        id: "qbittorrent",
        state: "unconfigured",
        detail: "Set QBITTORRENT_API_KEY or keep the seeded qBittorrent config file",
        count: 0,
      },
    };
  }
  try {
    const client = createQbittorrentClient(
      config.qbittorrent,
      Math.min(config.requestTimeoutMs, 2_000),
    );
    const torrents = await client.getTorrents();
    return {
      torrents,
      status: {
        id: "qbittorrent",
        state: "ok",
        count: torrents.filter(isActiveTorrent).length,
      },
    };
  } catch (error) {
    return {
      torrents: [],
      status: {
        id: "qbittorrent",
        state: stateForError(error),
        detail: errorMessage(error),
        count: 0,
      },
    };
  }
}
