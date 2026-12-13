import type { AppConfig } from "./config.js";
import type { DeleteSuggestion } from "./types.js";
import { createJellyfinClient, type JellyfinItem } from "./upstream/jellyfin.js";

/** These queries cover the whole library, so they get longer than a page load. */
const WATCH_DATA_TIMEOUT_MS = 15_000;

/** A Sonarr/Radarr title with files on disk that counts toward someone's limit. */
export interface OwnedTitle {
  service: "sonarr" | "radarr";
  kind: "movie" | "series";
  arrId: number;
  title: string;
  year?: number;
  imageUrl?: string;
  tmdbId?: number;
  tvdbId?: number;
  sizeBytes: number;
}

export interface WatchData {
  /** Movies, series and episodes with provider ids and added dates. */
  catalog: JellyfinItem[];
  /** Movies and episodes anyone on the server has started or finished. */
  watched: JellyfinItem[];
}

/**
 * Deleting a title removes it for everyone, so this reads every Jellyfin user's
 * history with the API key; a person's own token only sees their own. Any
 * failure rejects, because partial history would make titles look abandoned.
 */
export async function loadWatchData(config: AppConfig): Promise<WatchData> {
  const client = createJellyfinClient(
    config.services.jellyfin,
    Math.max(config.requestTimeoutMs, WATCH_DATA_TIMEOUT_MS),
  );
  const [catalog, users] = await Promise.all([client.listMediaDates(), client.listUsers()]);
  const histories = await Promise.all(
    users.map((user) => {
      if (!user.Id) {
        throw new Error("Jellyfin returned a user without an id");
      }
      return client.listWatchedItems(user.Id);
    }),
  );
  return { catalog, watched: histories.flat() };
}

/**
 * Stalest first. A title's age counts from its last watch or its newest file,
 * whichever is later, so something downloaded three months ago and never
 * watched ranks with something last watched three months ago, and a new season
 * keeps an old show off the top.
 */
export function rankDeleteSuggestions(
  titles: OwnedTitle[],
  catalog: JellyfinItem[],
  watched: JellyfinItem[],
): DeleteSuggestion[] {
  const idsByProvider = new Map<string, Set<string>>();
  const downloadedAt = new Map<string, number>();
  const watchedAt = new Map<string, number>();

  for (const item of catalog) {
    if (item.Type === "Episode") {
      keepLatest(downloadedAt, item.SeriesId, item.DateCreated);
      continue;
    }
    if (!item.Id) {
      continue;
    }
    // A series' own date is when its folder appeared; its episodes date the files.
    if (item.Type === "Movie") {
      keepLatest(downloadedAt, item.Id, item.DateCreated);
    }
    for (const provider of ["tmdb", "tvdb"] as const) {
      const value = providerId(item, provider);
      if (value !== undefined) {
        const key = `${item.Type}:${provider}:${value}`;
        const ids = idsByProvider.get(key) ?? new Set<string>();
        ids.add(item.Id);
        idsByProvider.set(key, ids);
      }
    }
  }
  for (const item of watched) {
    keepLatest(
      watchedAt,
      item.Type === "Episode" ? item.SeriesId : item.Id,
      item.UserData?.LastPlayedDate,
    );
  }

  const ranked: Array<{ touchedAt: number; suggestion: DeleteSuggestion }> = [];
  for (const { tmdbId, tvdbId, ...title } of titles) {
    const type = title.kind === "movie" ? "Movie" : "Series";
    // One movie can be several Jellyfin items when it has more than one file.
    const ids =
      (title.kind === "series" ? idsByProvider.get(`${type}:tvdb:${tvdbId}`) : undefined) ??
      idsByProvider.get(`${type}:tmdb:${tmdbId}`);
    if (!ids) {
      // Without a Jellyfin match nobody's history is known; do not guess.
      continue;
    }
    const lastWatched = latest(ids, watchedAt);
    const downloaded = latest(ids, downloadedAt);
    const touchedAt = Math.max(lastWatched ?? 0, downloaded ?? 0);
    if (touchedAt === 0) {
      continue;
    }
    ranked.push({
      touchedAt,
      suggestion: {
        ...title,
        ...(lastWatched !== undefined
          ? { lastWatchedAt: new Date(lastWatched).toISOString() }
          : {}),
        ...(downloaded !== undefined
          ? { downloadedAt: new Date(downloaded).toISOString() }
          : {}),
      },
    });
  }
  return ranked
    .sort(
      (left, right) =>
        left.touchedAt - right.touchedAt ||
        right.suggestion.sizeBytes - left.suggestion.sizeBytes,
    )
    .map((entry) => entry.suggestion);
}

function keepLatest(
  dates: Map<string, number>,
  id: string | undefined,
  value: string | undefined,
): void {
  const time = Date.parse(value ?? "");
  // Jellyfin writes year 1 for "unknown", which parses to a negative time.
  if (id && time > 0 && time > (dates.get(id) ?? 0)) {
    dates.set(id, time);
  }
}

function latest(ids: Set<string>, dates: Map<string, number>): number | undefined {
  const times = [...ids].flatMap((id) => dates.get(id) ?? []);
  return times.length === 0 ? undefined : Math.max(...times);
}

/** Jellyfin's provider keys vary in case (`Tmdb`, `tmdb`). */
function providerId(item: JellyfinItem, provider: string): string | undefined {
  return Object.entries(item.ProviderIds ?? {}).find(
    ([key]) => key.toLowerCase() === provider,
  )?.[1];
}
