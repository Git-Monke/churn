import type { ProwlarrConfig } from "../config.js";
import { UpstreamError } from "../errors.js";
import { deleteRequest, fetchJson } from "../http.js";

export interface ProwlarrIndexer {
  id?: number;
  name?: string;
  enable?: boolean;
  protocol?: string;
  privacy?: string;
  implementation?: string;
  /** Stable key: the definition file, or the implementation for built-in ones. */
  definitionName?: string;
  description?: string;
  language?: string;
  indexerUrls?: string[];
  capabilities?: { categories?: ProwlarrCategory[] };
  appProfileId?: number;
  priority?: number;
  tags?: number[];
  /** Settings, including tracker credentials. Never send these to the browser. */
  fields?: ProwlarrField[];
  presets?: unknown;
}

export interface ProwlarrField {
  name?: string;
  value?: unknown;
}

export interface ProwlarrIndexerStatus {
  indexerId?: number;
  disabledTill?: string;
}

export interface ProwlarrTag {
  id?: number;
  label?: string;
}

export interface ProwlarrAppProfile {
  id?: number;
}

export interface ProwlarrCategory {
  id?: number;
  name?: string;
  subCategories?: ProwlarrCategory[];
}

export interface ProwlarrRelease {
  guid?: string;
  title?: string;
  size?: number;
  indexerId?: number;
  indexer?: string;
  protocol?: string;
  seeders?: number;
  leechers?: number;
  ageHours?: number;
  publishDate?: string;
  infoHash?: string;
  magnetUrl?: string;
  downloadUrl?: string;
  categories?: ProwlarrCategory[];
}

export interface ProwlarrSearchOptions {
  /** Torznab category, e.g. 5000 for TV and 2000 for movies. */
  categories?: string;
  limit?: number;
  type?: "search" | "tvsearch" | "moviesearch";
}

export function createProwlarrClient(config: ProwlarrConfig, timeoutMs: number) {
  const authHeaders = (): Record<string, string> => {
    if (!config.apiKey) {
      throw new UpstreamError("prowlarr", "unauthorized", "Prowlarr API key is not configured");
    }
    return { "X-Api-Key": config.apiKey };
  };

  const get = <T>(path: string): Promise<T> =>
    fetchJson<T>("prowlarr", `${config.url}${path}`, {
      timeoutMs,
      headers: authHeaders(),
    });

  const send = <T>(method: "POST" | "PUT", path: string, body: unknown): Promise<T> =>
    fetchJson<T>("prowlarr", `${config.url}${path}`, {
      timeoutMs,
      headers: authHeaders(),
      method,
      body,
    });

  return {
    async listIndexers(): Promise<ProwlarrIndexer[]> {
      return get<ProwlarrIndexer[]>("/api/v1/indexer");
    },

    async getIndexer(id: number): Promise<ProwlarrIndexer> {
      return get<ProwlarrIndexer>(`/api/v1/indexer/${id}`);
    },

    /** Every indexer Prowlarr supports, as a template for `createIndexer`. */
    async listIndexerSchemas(): Promise<ProwlarrIndexer[]> {
      return get<ProwlarrIndexer[]>("/api/v1/indexer/schema");
    },

    /** Only indexers with recent failures have a status. */
    async listIndexerStatuses(): Promise<ProwlarrIndexerStatus[]> {
      return get<ProwlarrIndexerStatus[]>("/api/v1/indexerstatus");
    },

    async listTags(): Promise<ProwlarrTag[]> {
      return get<ProwlarrTag[]>("/api/v1/tag");
    },

    async listAppProfiles(): Promise<ProwlarrAppProfile[]> {
      return get<ProwlarrAppProfile[]>("/api/v1/appprofile");
    },

    /** Prowlarr tests the connection first, but only when `enable` is true. */
    async createIndexer(indexer: ProwlarrIndexer): Promise<ProwlarrIndexer> {
      return send<ProwlarrIndexer>("POST", "/api/v1/indexer", indexer);
    },

    /** The bulk endpoint changes one property and runs no connection test. */
    async setIndexerEnabled(id: number, enable: boolean): Promise<void> {
      await send("PUT", "/api/v1/indexer/bulk", { ids: [id], enable });
    },

    async testIndexer(indexer: ProwlarrIndexer): Promise<void> {
      await send("POST", "/api/v1/indexer/test", indexer);
    },

    async deleteIndexer(id: number): Promise<void> {
      await deleteRequest("prowlarr", `${config.url}/api/v1/indexer/${id}`, {
        timeoutMs,
        headers: authHeaders(),
      });
    },

    /** Search one indexer. Prowlarr fans out only to the id we give it. */
    async searchIndexer(
      indexerId: number,
      query: string,
      options: ProwlarrSearchOptions = {},
    ): Promise<ProwlarrRelease[]> {
      const params = new URLSearchParams({
        query,
        indexerIds: String(indexerId),
        type: options.type ?? "search",
        limit: String(options.limit ?? 100),
      });
      if (options.categories) {
        params.set("categories", options.categories);
      }
      return get<ProwlarrRelease[]>(`/api/v1/search?${params.toString()}`);
    },
  };
}

export type ProwlarrClient = ReturnType<typeof createProwlarrClient>;
