import type {
  ShowAvailability,
  ShowDetailResponse,
  ShowDownload,
  ShowEpisode,
  ShowSeason,
  ShowSeriesSummary,
  ShowSource,
} from "./types.js";
import { mapShowTorrentDownloads } from "./qbittorrent-show.js";
import type { JellyfinItem } from "./upstream/jellyfin.js";
import type { QbittorrentTorrent } from "./upstream/qbittorrent.js";
import type {
  ServarrEpisode,
  ServarrSeriesResource,
} from "./upstream/servarr.js";

export interface BuildShowDetailInput {
  source: ShowSource;
  series: ShowSeriesSummary;
  jellyfinSeasons?: JellyfinItem[];
  jellyfinEpisodes?: JellyfinItem[];
  sonarrEpisodes?: ServarrEpisode[];
  sonarrId?: number;
  /** Download status comes only from qBittorrent. */
  qbittorrentTorrents?: QbittorrentTorrent[];
}

interface EpisodeCandidate {
  key: string;
  seasonNumber: number;
  episodeNumber: number;
  jellyfin?: JellyfinItem;
  /** Jellyfin did not expose numeric indices; they came from the file path. */
  jellyfinInferred?: boolean;
  sonarr?: ServarrEpisode;
}

interface JellyfinEpisodeCoordinates {
  seasonNumber: number;
  episodeNumber: number;
}

/**
 * Season/episode numbers for a Jellyfin episode. Jellyfin leaves both null
 * when its scanner cannot parse the file name (for example a season pack whose
 * files are `EP01.mkv` inside `Season 1`), so fall back to the library path.
 */
export function jellyfinEpisodeCoordinates(
  episode: Pick<JellyfinItem, "ParentIndexNumber" | "IndexNumber" | "Path">,
): JellyfinEpisodeCoordinates | undefined {
  const indexed =
    Number.isInteger(episode.ParentIndexNumber) && Number.isInteger(episode.IndexNumber);
  if (indexed) {
    return {
      seasonNumber: episode.ParentIndexNumber as number,
      episodeNumber: episode.IndexNumber as number,
    };
  }
  const fromPath = episodePathCoordinates(episode.Path);
  const seasonNumber = Number.isInteger(episode.ParentIndexNumber)
    ? (episode.ParentIndexNumber as number)
    : fromPath?.seasonNumber;
  const episodeNumber = Number.isInteger(episode.IndexNumber)
    ? (episode.IndexNumber as number)
    : fromPath?.episodeNumber;
  if (seasonNumber === undefined || episodeNumber === undefined) {
    return undefined;
  }
  return { seasonNumber, episodeNumber };
}

function episodePathCoordinates(
  filePath: string | undefined,
): Partial<JellyfinEpisodeCoordinates> | undefined {
  if (!filePath) {
    return undefined;
  }
  const normalized = filePath.replace(/\\/g, "/");
  const lastSlash = normalized.lastIndexOf("/");
  const directory = lastSlash === -1 ? "" : normalized.slice(0, lastSlash);
  const seasonMatch = /(?:^|\/)Season[ ._-]*(\d{1,3})$/i.exec(directory);
  const fileName = normalized.slice(lastSlash + 1);
  const stem = fileName.replace(/\.[^.]+$/, "");
  const episodeMatch =
    /(?:^|[^A-Za-z0-9])S\d{1,3}[ ._-]*E(\d{1,3})(?=$|[^A-Za-z0-9])/i.exec(stem) ??
    /(?:^|[^A-Za-z0-9])(?:EP|Episode)[ ._-]*0*(\d{1,3})(?=$|[^A-Za-z0-9])/i.exec(stem) ??
    /(?:^|[^A-Za-z0-9])E[ ._-]*0*(\d{1,3})(?=$|[^A-Za-z0-9])/i.exec(stem);
  const seasonNumber = seasonMatch
    ? Number.parseInt(seasonMatch[1] ?? "", 10)
    : undefined;
  const episodeNumber = episodeMatch
    ? Number.parseInt(episodeMatch[1] ?? "", 10)
    : undefined;
  if (seasonNumber === undefined && episodeNumber === undefined) {
    return undefined;
  }
  return {
    ...(Number.isInteger(seasonNumber) ? { seasonNumber } : {}),
    ...(Number.isInteger(episodeNumber) ? { episodeNumber } : {}),
  };
}

export function buildShowDetail(input: BuildShowDetailInput): {
  defaultSeason?: number;
  seasons: ShowSeason[];
  episodes: ShowEpisode[];
} {
  const candidates = new Map<string, EpisodeCandidate>();
  const jellyfinSeasonNames = new Map<number, string>();
  const jellyfinSeasonNumbers = new Set<number>();

  for (const season of input.jellyfinSeasons ?? []) {
    const number = season.IndexNumber;
    if (!Number.isInteger(number)) {
      continue;
    }
    jellyfinSeasonNumbers.add(number as number);
    if (season.Name) {
      jellyfinSeasonNames.set(number as number, season.Name);
    }
  }

  for (const episode of input.jellyfinEpisodes ?? []) {
    const coordinates = jellyfinEpisodeCoordinates(episode);
    if (!coordinates) {
      continue;
    }
    const { seasonNumber, episodeNumber } = coordinates;
    const key = episodeKey(seasonNumber, episodeNumber);
    const inferred =
      !Number.isInteger(episode.ParentIndexNumber) ||
      !Number.isInteger(episode.IndexNumber);
    candidates.set(key, {
      key,
      seasonNumber,
      episodeNumber,
      jellyfin: episode,
      ...(inferred ? { jellyfinInferred: true } : {}),
    });
  }

  for (const episode of input.sonarrEpisodes ?? []) {
    if (!Number.isInteger(episode.seasonNumber) || !Number.isInteger(episode.episodeNumber)) {
      continue;
    }
    const key = episodeKey(episode.seasonNumber as number, episode.episodeNumber as number);
    const existing = candidates.get(key);
    if (existing) {
      existing.sonarr = episode;
    } else {
      candidates.set(key, {
        key,
        seasonNumber: episode.seasonNumber as number,
        episodeNumber: episode.episodeNumber as number,
        sonarr: episode,
      });
    }
  }

  // Match active qBittorrent downloads against every episode candidate, not
  // just missing ones, so an upgrade/replacement stays visible beside a playable
  // Jellyfin episode. Sonarr/Radarr queue state is deliberately not consulted.
  const downloads = mapShowTorrentDownloads(
    input.qbittorrentTorrents ?? [],
    input.series.title,
    [...candidates.values()],
    { seriesId: input.sonarrId },
  );
  const fallbackImage = input.series.imageUrl;
  const episodes = [...candidates.values()]
    .sort((left, right) =>
      left.seasonNumber === right.seasonNumber
        ? left.episodeNumber - right.episodeNumber
        : left.seasonNumber - right.seasonNumber,
    )
    .map((candidate) =>
      mapEpisode(candidate, downloads.get(candidate.key), fallbackImage),
    );

  const seasonNumbers = new Set<number>(jellyfinSeasonNumbers);
  for (const episode of episodes) {
    seasonNumbers.add(episode.seasonNumber);
  }

  const seasons = [...seasonNumbers]
    .sort((left, right) => left - right)
    .map((seasonNumber) => summarizeSeason(seasonNumber, seasonsName(seasonNumber, jellyfinSeasonNames), episodes));

  return {
    defaultSeason: pickDefaultSeason(seasons, episodes),
    seasons,
    episodes,
  };
}

function mapEpisode(
  candidate: EpisodeCandidate,
  download: ShowDownload | undefined,
  fallbackImage: string | undefined,
): ShowEpisode {
  const { jellyfin, sonarr } = candidate;
  const episode: ShowEpisode = {
    key: candidate.key,
    seasonNumber: candidate.seasonNumber,
    episodeNumber: candidate.episodeNumber,
    title:
      (candidate.jellyfinInferred ? undefined : jellyfin?.Name?.trim()) ||
      sonarr?.title?.trim() ||
      jellyfin?.Name?.trim() ||
      `Episode ${candidate.episodeNumber}`,
    availability: availabilityFor(candidate),
  };

  assignIfDefined(episode, "overview", jellyfin?.Overview ?? sonarr?.overview);
  assignIfDefined(episode, "airDate", jellyfin?.PremiereDate ?? sonarr?.airDateUtc);
  assignIfDefined(episode, "runtimeMinutes", runtimeMinutes(jellyfin?.RunTimeTicks));
  assignIfDefined(episode, "imageUrl", jellyfinImageUrl(jellyfin) ?? fallbackImage);
  assignIfDefined(episode, "monitored", sonarr?.monitored);
  assignIfDefined(episode, "jellyfinId", jellyfin?.Id);
  assignWatchState(episode, jellyfin);
  if (!jellyfin && sonarr?.hasFile) {
    episode.imported = true;
  }
  if (download) {
    // A finished torrent can stay in qBittorrent while it seeds, but once
    // Jellyfin exposes the episode the "waiting for indexing" overlay is stale
    // and contradicts the play button. Keep active downloads/upgrades visible.
    const staleImport =
      (episode.availability === "jellyfin" || episode.imported === true) &&
      download.status === "importing";
    if (!staleImport) {
      episode.download = download;
    }
  }
  return episode;
}

/**
 * Jellyfin's per-user watch state. `Played` is authoritative: Jellyfin flips it
 * itself from the player's stop report, so Churn adds no threshold of its own.
 * Episodes without user data (Sonarr-only, or a request that named no user) are
 * left unmarked rather than guessed at.
 */
function assignWatchState(episode: ShowEpisode, jellyfin: JellyfinItem | undefined): void {
  const userData = jellyfin?.UserData;
  if (!userData) {
    return;
  }
  assignIfDefined(episode, "lastPlayedDate", userData.LastPlayedDate);
  if (userData.Played === true) {
    episode.played = true;
    return;
  }
  const percent = progressPercent(userData, jellyfin?.RunTimeTicks);
  if (percent !== undefined) {
    episode.progressPercent = percent;
  }
}

/**
 * How far a started, not-yet-played episode got, clamped to 1–99 so the bar is
 * visible from the first seconds and never looks finished while Jellyfin still
 * counts the episode as unplayed.
 */
function progressPercent(
  userData: NonNullable<JellyfinItem["UserData"]>,
  runtimeTicks: number | undefined,
): number | undefined {
  const positionTicks = userData.PlaybackPositionTicks ?? 0;
  if (positionTicks <= 0) {
    return undefined;
  }
  const reported = userData.PlayedPercentage;
  const percent =
    reported !== undefined && Number.isFinite(reported) && reported > 0
      ? reported
      : runtimeTicks !== undefined && runtimeTicks > 0
        ? (positionTicks / runtimeTicks) * 100
        : undefined;
  if (percent === undefined) {
    return undefined;
  }
  return Math.min(99, Math.max(1, Math.round(percent * 10) / 10));
}

/**
 * Jellyfin alone determines playability. A Sonarr file that Jellyfin has not
 * indexed is exposed through `imported`, not through an availability value that
 * would make the episode look playable.
 */
function availabilityFor(candidate: EpisodeCandidate): ShowAvailability {
  if (candidate.jellyfin) {
    return "jellyfin";
  }
  if (
    candidate.sonarr?.airDateUtc &&
    Date.parse(candidate.sonarr.airDateUtc) > Date.now()
  ) {
    return "upcoming";
  }
  return "missing";
}

function summarizeSeason(seasonNumber: number, name: string, episodes: ShowEpisode[]): ShowSeason {
  const inSeason = episodes.filter((episode) => episode.seasonNumber === seasonNumber);
  return {
    seasonNumber,
    name,
    episodeCount: inSeason.length,
    availableCount: inSeason.filter((episode) => episode.availability === "jellyfin").length,
    downloadingCount: inSeason.filter((episode) => episode.download !== undefined).length,
  };
}

function pickDefaultSeason(seasons: ShowSeason[], episodes: ShowEpisode[]): number | undefined {
  const available = seasons.find((season) => season.availableCount > 0);
  if (available) {
    return available.seasonNumber;
  }
  const downloading = seasons.find((season) => season.downloadingCount > 0);
  if (downloading) {
    return downloading.seasonNumber;
  }
  const nonSpecial = seasons.find((season) => season.seasonNumber > 0);
  if (nonSpecial) {
    return nonSpecial.seasonNumber;
  }
  return seasons[0]?.seasonNumber ?? episodes[0]?.seasonNumber;
}

function seasonsName(seasonNumber: number, jellyfinNames: Map<number, string>): string {
  if (seasonNumber === 0) {
    return jellyfinNames.get(0) ?? "Specials";
  }
  return jellyfinNames.get(seasonNumber) ?? `Season ${seasonNumber}`;
}

function episodeKey(seasonNumber: number, episodeNumber: number): string {
  return `s${String(seasonNumber).padStart(2, "0")}e${String(episodeNumber).padStart(2, "0")}`;
}

function jellyfinImageUrl(item: JellyfinItem | undefined): string | undefined {
  const tag = item?.ImageTags?.Primary;
  if (!item?.Id || !tag) {
    return undefined;
  }
  return `/api/library/images/${encodeURIComponent(item.Id)}?tag=${encodeURIComponent(tag)}`;
}

function runtimeMinutes(ticks: number | undefined): number | undefined {
  return ticks === undefined ? undefined : Math.round(ticks / 600_000_000);
}

function assignIfDefined<T extends object, K extends keyof T>(
  target: T,
  key: K,
  value: T[K] | undefined,
): void {
  if (value !== undefined) {
    target[key] = value;
  }
}
