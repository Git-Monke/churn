import type { ServiceConfig } from "../config.js";
import { UpstreamError, isUnreachable } from "../errors.js";
import { deleteRequest, fetchJson, fetchWithTimeout, postJson } from "../http.js";

export interface ServarrSystemStatus {
  appName?: string;
  instanceName?: string;
  version?: string;
}

export type ArrServiceId = "sonarr" | "radarr";

export interface ServarrQualityProfile {
  id: number;
  name: string;
}

export interface ServarrIndexer {
  id?: number;
  name?: string;
  implementation?: string;
  enable?: boolean;
  protocol?: string;
}

export interface ServarrRootFolder {
  id?: number;
  path: string;
  accessible: boolean;
  freeSpace?: number;
}

export interface ServarrDiskSpace {
  path: string;
  label?: string;
  freeSpace?: number;
  totalSpace?: number;
}

export interface ServarrImage {
  coverType?: string;
  url?: string;
  remoteUrl?: string;
}

export interface ServarrRating {
  value?: number;
  votes?: number;
}

export interface ServarrSeason {
  seasonNumber: number;
  monitored: boolean;
  statistics?: {
    episodeFileCount?: number;
    episodeCount?: number;
    totalEpisodeCount?: number;
    percentOfEpisodes?: number;
  };
}

export interface ServarrSeriesStatistics {
  episodeFileCount?: number;
  episodeCount?: number;
  totalEpisodeCount?: number;
  percentOfEpisodes?: number;
  /** Bytes the series occupies on disk. */
  sizeOnDisk?: number;
}

export interface ServarrMovieStatistics {
  movieFileCount?: number;
  /** Bytes the movie occupies on disk. */
  sizeOnDisk?: number;
}

export interface ServarrLookupBase {
  id?: number;
  /** When the title was added to the arr; year 0001 on lookup results. */
  added?: string;
  title?: string;
  year?: number;
  overview?: string;
  certification?: string;
  runtime?: number;
  genres?: string[];
  images?: ServarrImage[];
  titleSlug?: string;
  imdbId?: string;
  /** Absolute library folder as seen inside the arr container. */
  path?: string;
  rootFolderPath?: string;
}

export interface ServarrSeriesResource extends ServarrLookupBase {
  network?: string;
  tvdbId?: number;
  tmdbId?: number;
  seasons?: ServarrSeason[];
  ratings?: ServarrRating;
  statistics?: ServarrSeriesStatistics;
}

export interface ServarrMovieResource extends ServarrLookupBase {
  studio?: string;
  tmdbId?: number;
  hasFile?: boolean;
  statistics?: ServarrMovieStatistics;
  ratings?: {
    imdb?: ServarrRating;
    tmdb?: ServarrRating;
  };
}

export interface ServarrQueueStatusMessage {
  title?: string;
  messages?: string[];
}

export interface ServarrQueueRecord {
  id?: number;
  downloadId?: string;
  title?: string;
  status?: string;
  trackedDownloadStatus?: string;
  trackedDownloadState?: string;
  size?: number;
  sizeleft?: number;
  timeleft?: string;
  estimatedCompletionTime?: string;
  protocol?: string;
  downloadClient?: string;
  indexer?: string;
  seriesId?: number;
  episodeId?: number;
  seasonNumber?: number;
  movieId?: number;
  quality?: {
    quality?: {
      name?: string;
    };
  };
  statusMessages?: ServarrQueueStatusMessage[];
  /** Populated by the qBittorrent overlay; arr never sends this field. */
  downloadSpeed?: number;
}

export interface ServarrQueueResponse {
  page?: number;
  pageSize?: number;
  totalRecords?: number;
  records?: ServarrQueueRecord[];
}

export interface ServarrReleaseQuality {
  id?: number;
  name?: string;
  source?: string;
  /** Radarr only: remux, brdisk, rawhd, screener, regional or none. */
  modifier?: string;
  resolution?: number;
}

export interface ServarrReleaseQualityModel {
  quality?: ServarrReleaseQuality;
  revision?: {
    version?: number;
    real?: number;
    isRepack?: boolean;
  };
}

export interface ServarrLanguage {
  id?: number;
  name?: string;
}

export interface ServarrSeriesTitleInfo {
  title?: string;
  titleWithoutYear?: string;
  year?: number;
}

/** Sonarr's parsed release metadata from `/api/v3/parse`. */
export interface ServarrParsedEpisodeInfo {
  releaseTitle?: string;
  seriesTitle?: string;
  seriesTitleInfo?: ServarrSeriesTitleInfo;
  quality?: ServarrReleaseQualityModel;
  seasonNumber?: number;
  episodeNumbers?: number[];
  absoluteEpisodeNumbers?: number[];
  fullSeason?: boolean;
  isPartialSeason?: boolean;
  isMultiSeason?: boolean;
  releaseType?: string;
}

/** Radarr's parsed release metadata from `/api/v3/parse`. */
export interface ServarrParsedMovieInfo {
  movieTitles?: string[];
  movieTitle?: string;
  primaryMovieTitle?: string;
  year?: number;
  quality?: ServarrReleaseQualityModel;
}

export interface ServarrParseResponse {
  title?: string;
  parsedEpisodeInfo?: ServarrParsedEpisodeInfo;
  parsedMovieInfo?: ServarrParsedMovieInfo;
}

export interface ServarrReleaseEpisode {
  id?: number;
  seasonNumber?: number;
  episodeNumber?: number;
  absoluteEpisodeNumber?: number;
  title?: string;
}

/** A release returned by Sonarr's interactive season/episode search. */
export interface ServarrRelease {
  guid?: string;
  indexerId?: number;
  indexer?: string;
  title?: string;
  size?: number;
  quality?: ServarrReleaseQualityModel;
  qualityWeight?: number;
  releaseWeight?: number;
  seasonNumber?: number;
  seasonNumbers?: number[];
  episodeNumbers?: number[];
  mappedSeasonNumber?: number;
  mappedEpisodeNumbers?: number[];
  mappedEpisodeInfo?: ServarrReleaseEpisode[];
  approved?: boolean;
  rejected?: boolean;
  temporarilyRejected?: boolean;
  downloadAllowed?: boolean;
  rejections?: string[];
  protocol?: string;
  seeders?: number;
  leechers?: number;
  ageHours?: number;
  publishDate?: string;
  infoUrl?: string;
  infoHash?: string;
  releaseHash?: string;
  magnetUrl?: string;
  downloadUrl?: string;
  fullSeason?: boolean;
  languages?: ServarrLanguage[];
}

export interface ServarrEpisode {
  id?: number;
  seriesId?: number;
  seasonNumber?: number;
  episodeNumber?: number;
  absoluteEpisodeNumber?: number;
  title?: string;
  overview?: string;
  airDateUtc?: string;
  hasFile?: boolean;
  monitored?: boolean;
  episodeFileId?: number;
}

export interface ServarrMediaCover {
  body: Buffer;
  contentType: string;
}

/**
 * One row from `/api/v3/history/since`. churn only reads
 * `downloadFolderImported` rows: that event is written after the arr has moved
 * the files into the library, which is the moment Jellyfin can actually see
 * them.
 */
export interface ServarrHistoryRecord {
  id?: number;
  eventType?: string;
  date?: string;
  seriesId?: number;
  episodeId?: number;
  movieId?: number;
  sourceTitle?: string;
  downloadId?: string;
}

/** Posters and fanart are a few hundred KB; anything huge is not artwork. */
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

/**
 * Lookups are answered by SkyHook, the metadata proxy both arrs share. It stalls
 * for tens of seconds often enough to be felt in search, so a lookup gets a short
 * timeout and one retry: a healthy attempt answers in ~200ms, while waiting out a
 * stalled one would block the search for the arr's 100s ceiling.
 */
const LOOKUP_TIMEOUT_MS = 5_000;
const LOOKUP_ATTEMPTS = 2;

export function createArrClient(service: ArrServiceId, config: ServiceConfig, timeoutMs: number) {
  const authHeaders = (): Record<string, string> => {
    if (!config.apiKey) {
      throw new UpstreamError(service, "unauthorized", `${service} API key is not configured`);
    }
    return { "X-Api-Key": config.apiKey };
  };

  const get = <T>(path: string, ms = timeoutMs): Promise<T> =>
    fetchJson<T>(service, `${config.url}${path}`, { timeoutMs: ms, headers: authHeaders() });

  /** Retries a lookup once when the attempt timed out or never connected. */
  const getLookup = async <T>(path: string): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await get<T>(path, LOOKUP_TIMEOUT_MS);
      } catch (error) {
        if (attempt >= LOOKUP_ATTEMPTS || !isUnreachable(error)) {
          throw error;
        }
      }
    }
  };

  return {
    async getSystemStatus(): Promise<ServarrSystemStatus> {
      return get<ServarrSystemStatus>("/api/v3/system/status");
    },

    async lookupSeries(term: string): Promise<ServarrSeriesResource[]> {
      const query = new URLSearchParams({ term });
      return getLookup<ServarrSeriesResource[]>(`/api/v3/series/lookup?${query.toString()}`);
    },

    async lookupMovie(term: string): Promise<ServarrMovieResource[]> {
      const query = new URLSearchParams({ term });
      return getLookup<ServarrMovieResource[]>(`/api/v3/movie/lookup?${query.toString()}`);
    },

    /** Parse a release title with the arr's own release-name parser. */
    async parseTitle(title: string): Promise<ServarrParseResponse> {
      const query = new URLSearchParams({ title });
      return get<ServarrParseResponse>(`/api/v3/parse?${query.toString()}`);
    },

    async listSeries(): Promise<ServarrSeriesResource[]> {
      return get<ServarrSeriesResource[]>("/api/v3/series");
    },

    async listMovies(): Promise<ServarrMovieResource[]> {
      return get<ServarrMovieResource[]>("/api/v3/movie");
    },

    async getIndexers(): Promise<ServarrIndexer[]> {
      return get<ServarrIndexer[]>("/api/v3/indexer");
    },

    async getQualityProfiles(): Promise<ServarrQualityProfile[]> {
      return get<ServarrQualityProfile[]>("/api/v3/qualityprofile");
    },

    async getRootFolders(): Promise<ServarrRootFolder[]> {
      return get<ServarrRootFolder[]>("/api/v3/rootfolder");
    },

    async getDiskSpace(): Promise<ServarrDiskSpace[]> {
      return get<ServarrDiskSpace[]>("/api/v3/diskspace");
    },

    async getQueue(): Promise<ServarrQueueRecord[]> {
      const query = new URLSearchParams({ page: "1", pageSize: "1000" });
      if (service === "sonarr") {
        query.set("includeUnknownSeriesItems", "true");
      }
      const response = await get<ServarrQueueResponse>(`/api/v3/queue?${query.toString()}`);
      return response.records ?? [];
    },

    /** Cancel one queue record and remove the release from the download client. */
    async removeQueueRecord(
      queueId: number,
      options: { blocklist?: boolean; skipRedownload?: boolean } = {},
    ): Promise<void> {
      const query = new URLSearchParams({
        removeFromClient: "true",
        blocklist: String(options.blocklist ?? false),
        skipRedownload: String(options.skipRedownload ?? true),
        changeCategory: "false",
      });
      await deleteRequest(service, `${config.url}/api/v3/queue/${queueId}?${query.toString()}`, {
        timeoutMs,
        headers: authHeaders(),
      });
    },

    async deleteMovie(id: number, deleteFiles = true): Promise<void> {
      const query = new URLSearchParams({
        deleteFiles: String(deleteFiles),
        addImportExclusion: "false",
      });
      await deleteRequest(service, `${config.url}/api/v3/movie/${id}?${query.toString()}`, {
        timeoutMs,
        headers: authHeaders(),
      });
    },

    async deleteSeries(id: number, deleteFiles = true): Promise<void> {
      const query = new URLSearchParams({
        deleteFiles: String(deleteFiles),
        addImportExclusion: "false",
      });
      await deleteRequest(service, `${config.url}/api/v3/series/${id}?${query.toString()}`, {
        timeoutMs,
        headers: authHeaders(),
      });
    },

    async getSeries(id: number): Promise<ServarrSeriesResource> {
      return get<ServarrSeriesResource>(`/api/v3/series/${id}`);
    },

    async getMovie(id: number): Promise<ServarrMovieResource> {
      return get<ServarrMovieResource>(`/api/v3/movie/${id}`);
    },

    /** Imports that finished after `date` (ISO 8601), newest data included. */
    async getImportsSince(date: string): Promise<ServarrHistoryRecord[]> {
      const query = new URLSearchParams({ date, eventType: "downloadFolderImported" });
      return get<ServarrHistoryRecord[]>(`/api/v3/history/since?${query.toString()}`);
    },

    async getEpisodes(seriesId: number): Promise<ServarrEpisode[]> {
      const query = new URLSearchParams({ seriesId: String(seriesId) });
      return get<ServarrEpisode[]>(`/api/v3/episode?${query.toString()}`);
    },

    /** The arr release API has no indexer filter; it searches every enabled indexer. */
    async getSeasonReleases(
      seriesId: number,
      seasonNumber: number,
    ): Promise<ServarrRelease[]> {
      const query = new URLSearchParams({
        seriesId: String(seriesId),
        seasonNumber: String(seasonNumber),
      });
      return get<ServarrRelease[]>(`/api/v3/release?${query.toString()}`);
    },

    async getEpisodeReleases(seriesId: number, episodeId: number): Promise<ServarrRelease[]> {
      const query = new URLSearchParams({
        seriesId: String(seriesId),
        episodeId: String(episodeId),
      });
      return get<ServarrRelease[]>(`/api/v3/release?${query.toString()}`);
    },

    /** The arr release API has no indexer filter; it searches every enabled indexer. */
    async getMovieReleases(movieId: number): Promise<ServarrRelease[]> {
      const query = new URLSearchParams({ movieId: String(movieId) });
      return get<ServarrRelease[]>(`/api/v3/release?${query.toString()}`);
    },

    /** Ask the arr to search itself (used when churn finds no usable release). */
    async runCommand(payload: Record<string, unknown>): Promise<unknown> {
      return postJson<unknown>(service, `${config.url}/api/v3/command`, payload, {
        timeoutMs,
        headers: authHeaders(),
      });
    },

    async grabRelease(payload: Record<string, unknown>): Promise<unknown> {
      return postJson<unknown>(
        service,
        `${config.url}/api/v3/release`,
        payload,
        { timeoutMs, headers: authHeaders() },
      );
    },

    async addSeries(payload: Record<string, unknown>): Promise<ServarrSeriesResource> {
      return postJson<ServarrSeriesResource>(
        service,
        `${config.url}/api/v3/series`,
        payload,
        { timeoutMs, headers: authHeaders() },
      );
    },

    /** Update an existing series, including its per-season monitoring flags. */
    async updateSeries(
      id: number,
      payload: Record<string, unknown>,
    ): Promise<ServarrSeriesResource> {
      return fetchJson<ServarrSeriesResource>(
        service,
        `${config.url}/api/v3/series/${id}`,
        { timeoutMs, headers: authHeaders(), method: "PUT", body: payload },
      );
    },

    async addMovie(payload: Record<string, unknown>): Promise<ServarrMovieResource> {
      return postJson<ServarrMovieResource>(
        service,
        `${config.url}/api/v3/movie`,
        payload,
        { timeoutMs, headers: authHeaders() },
      );
    },

    /** Update an existing movie, for example to enable monitoring before a grab. */
    async updateMovie(
      id: number,
      payload: Record<string, unknown>,
    ): Promise<ServarrMovieResource> {
      return fetchJson<ServarrMovieResource>(
        service,
        `${config.url}/api/v3/movie/${id}`,
        { timeoutMs, headers: authHeaders(), method: "PUT", body: payload },
      );
    },

    /**
     * Fetch artwork from a public CDN URL (not the session-protected
     * `/MediaCoverProxy/...` path on the app itself).
     */
    async getRemoteImage(url: string): Promise<ServarrMediaCover | null> {
      const response = await fetchWithTimeout(
        service,
        url,
        { headers: { accept: "image/*" } },
        timeoutMs,
      );
      if (response.status === 404) {
        return null;
      }
      if (!response.ok) {
        throw new UpstreamError(
          service,
          "http",
          `${service} artwork returned HTTP ${response.status}`,
          response.status,
        );
      }
      const contentType = response.headers.get("content-type") ?? "";
      if (!contentType.startsWith("image/")) {
        throw new UpstreamError(
          service,
          "http",
          `${service} artwork was not an image`,
          response.status,
        );
      }
      const body = Buffer.from(await response.arrayBuffer());
      if (body.byteLength > MAX_IMAGE_BYTES) {
        throw new UpstreamError(service, "http", `${service} artwork was too large`, 413);
      }
      return { body, contentType };
    },
  };
}

export type ArrClient = ReturnType<typeof createArrClient>;
