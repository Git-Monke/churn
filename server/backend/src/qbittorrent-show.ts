import { queueRecordSeasons } from "./activity.js";
import {
  isDirectDownloadTorrent,
  parseCoverageTag,
  parseMediaDownloadTag,
  type DownloadCoverage,
} from "./direct-grab.js";
import {
  isAwaitingMetadata,
  metadataStatusMessage,
  metadataWaitExpired,
} from "./metadata-wait.js";
import { formatDuration } from "./torrent-progress.js";
import type { ShowDownload } from "./types.js";
import type { QbittorrentTorrent } from "./upstream/qbittorrent.js";

interface ShowEpisodeIdentity {
  key: string;
  seasonNumber: number;
  episodeNumber: number;
}

export interface ShowTorrentMapOptions {
  /** Sonarr id, to recognise the torrents churn tagged for this show. */
  seriesId?: number;
  now?: () => number;
}

/**
 * qBittorrent can contain a download that Sonarr never queued, for example when
 * the torrent already existed and Sonarr's add was rejected. Match those
 * torrents by the show title and season/episode markers so the show page can
 * still show live progress instead of prompting for another release.
 *
 * Downloads churn started carry the show's id, which is trusted before any name:
 * anime releases in particular may not name the show or season as Sonarr does.
 */
export function mapShowTorrentDownloads(
  torrents: QbittorrentTorrent[],
  seriesTitle: string,
  episodes: ShowEpisodeIdentity[],
  options: ShowTorrentMapOptions = {},
): Map<string, ShowDownload> {
  const now = options.now?.() ?? Date.now();
  const downloads = new Map<string, ShowDownload>();
  const titleTokens = tokenize(seriesTitle);

  for (const torrent of torrents) {
    const name = torrent.name?.trim() ?? "";
    const coverage = isTaggedForSeries(torrent, options.seriesId)
      ? taggedCoverage(torrent, name)
      : titleTokens.length > 0 && torrentBelongsToShow(name, titleTokens)
        ? namedCoverage(name)
        : undefined;
    if (!coverage) {
      continue;
    }

    const wholeSeasons = coverage.episodeNumbers.length === 0;
    const download = torrentDownload(torrent, name, now, wholeSeasons);
    const covered = episodes.filter(
      (episode) =>
        coverage.seasonNumbers.includes(episode.seasonNumber) &&
        (wholeSeasons || coverage.episodeNumbers.includes(episode.episodeNumber)),
    );
    for (const episode of covered) {
      // A real Sonarr queue record is more accurate; buildShowDetail merges
      // those afterwards, so keep the first fallback per episode stable.
      if (!downloads.has(episode.key)) {
        downloads.set(episode.key, download);
      }
    }
  }

  return downloads;
}

/** True when churn started this download for the show with this Sonarr id. */
export function isTaggedForSeries(
  torrent: QbittorrentTorrent,
  seriesId: number | undefined,
): boolean {
  const link = parseMediaDownloadTag(torrent.tags);
  return seriesId !== undefined && link?.kind === "series" && link.arrId === seriesId;
}

function taggedCoverage(torrent: QbittorrentTorrent, name: string): DownloadCoverage | undefined {
  const tagged = parseCoverageTag(torrent.tags);
  if (tagged) {
    return tagged;
  }
  // churn saves one season, or part of it, in that season's folder.
  const folder = torrent.save_path?.match(/(?:^|\/)Season[ ._-]*0*(\d{1,3})\/?$/i)?.[1];
  const named = namedCoverage(name);
  if (folder === undefined) {
    return named;
  }
  const season = Number(folder);
  return named?.seasonNumbers.length === 1 && named.seasonNumbers[0] === season
    ? named
    : { seasonNumbers: [season], episodeNumbers: [] };
}

function namedCoverage(name: string): DownloadCoverage | undefined {
  const seasonNumber = seasonNumberFromTitle(name);
  const seasonNumbers = queueRecordSeasons({ title: name, seasonNumber });
  const episodeNumber = episodeNumberFromTitle(name);
  if (seasonNumbers.length === 0 || (episodeNumber !== undefined && seasonNumber === undefined)) {
    return undefined;
  }
  return { seasonNumbers, episodeNumbers: episodeNumber === undefined ? [] : [episodeNumber] };
}

/** Compare the title words before the `S01`/`S01E02` marker. */
export function torrentBelongsToShow(name: string, titleTokens: string[]): boolean {
  const tokens = tokenize(name);
  const markerIndex = tokens.findIndex((token) => /^s\d{1,3}(?:e\d{1,3})?$/.test(token));
  if (markerIndex < titleTokens.length) {
    return false;
  }
  if (!titleTokens.every((token, index) => tokens[index] === token)) {
    return false;
  }
  // Permit a year or country qualifier between the show title and season, such
  // as "The.Office.US.S01" or "Show.2020.S01", but nothing else.
  return tokens
    .slice(titleTokens.length, markerIndex)
    .every((token) => /^(?:19|20)\d{2}$/.test(token) || /^(?:us|uk|au|ca)$/.test(token));
}

function torrentDownload(
  torrent: QbittorrentTorrent,
  name: string,
  now: number,
  seasonPack: boolean,
): ShowDownload {
  const progress = fraction(torrent.progress);
  const percent = progress === undefined ? 0 : Math.round(progress * 100);
  const state = (torrent.state ?? "").toLowerCase();
  const complete = progress !== undefined && progress >= 0.999;
  const failed = state === "error" || state === "missingfiles";
  const queued = isQueued(torrent);
  const awaitingMetadata = isAwaitingMetadata(torrent);

  const download: ShowDownload = {
    status: failed
      ? "warning"
      : complete
        ? "importing"
        : awaitingMetadata
          ? metadataWaitExpired(torrent, now)
            ? "warning"
            : "queued"
          : queued
            ? "queued"
            : "downloading",
    progress: percent,
    downloadClient: "qBittorrent",
    protocol: "torrent",
    untracked: true,
  };
  const size = positive(torrent.size);
  if (size !== undefined) {
    download.sizeBytes = size;
    const amountLeft = nonNegative(torrent.amount_left);
    const remaining =
      amountLeft !== undefined && amountLeft <= size
        ? amountLeft
        : progress !== undefined
          ? Math.round(size * (1 - progress))
          : undefined;
    if (remaining !== undefined) {
      download.sizeLeftBytes = remaining;
    }
  }
  const speed = nonNegative(torrent.dlspeed);
  if (speed !== undefined) {
    download.downloadSpeedBytes = speed;
  }
  const connectedSeeders = nonNegative(torrent.num_seeds);
  if (connectedSeeders !== undefined) {
    download.connectedSeeders = connectedSeeders;
  }
  const swarmSeeders = nonNegative(torrent.num_complete);
  if (swarmSeeders !== undefined) {
    download.swarmSeeders = swarmSeeders;
  }
  const eta = nonNegative(torrent.eta);
  if (eta !== undefined && eta > 0 && eta < 8_640_000) {
    download.timeLeft = formatDuration(eta);
  }
  const quality = qualityFromTitle(name);
  if (quality) {
    download.quality = quality;
  }
  if (seasonPack) {
    download.seasonPack = true;
  }
  if (failed) {
    download.statusMessages = [`qBittorrent reports ${torrent.state}.`];
  } else if (awaitingMetadata) {
    download.statusMessages = [metadataStatusMessage(torrent, now)];
  } else if (complete) {
    download.statusMessages = [
      isDirectDownloadTorrent(torrent)
        ? "Download finished in qBittorrent. Jellyfin has not indexed it yet."
        : "Download finished in qBittorrent. Sonarr has not imported it yet.",
    ];
  } else if (state === "stalleddl") {
    download.statusMessages = ["qBittorrent is stalled and not receiving data."];
  }
  return download;
}

function isQueued(torrent: QbittorrentTorrent): boolean {
  const state = torrent.state?.toLowerCase() ?? "";
  return (
    state.startsWith("queued") ||
    state.startsWith("paused") ||
    state.startsWith("stalled") ||
    state === "metadl"
  );
}

export function seasonNumberFromTitle(name: string): number | undefined {
  const match = name.match(/(?:^|[^A-Za-z0-9])S(\d{1,3})(?:[\s._-]*E\d{1,3})?(?=$|[^A-Za-z0-9])/i);
  if (!match) {
    return undefined;
  }
  const season = Number.parseInt(match[1] ?? "", 10);
  return Number.isInteger(season) ? season : undefined;
}

function episodeNumberFromTitle(name: string): number | undefined {
  const match = name.match(/(?:^|[^A-Za-z0-9])S\d{1,3}[\s._-]*E(\d{1,3})(?=$|[^A-Za-z0-9])/i);
  if (!match) {
    return undefined;
  }
  const episode = Number.parseInt(match[1] ?? "", 10);
  return Number.isInteger(episode) ? episode : undefined;
}

export function qualityFromTitle(name: string): string | undefined {
  const match = name.match(/(?:^|[^0-9])(2160p|1080p|720p|480p)(?=$|[^0-9])/i);
  return match?.[1]?.toLowerCase();
}

export function tokenize(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function fraction(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : undefined;
}

function positive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function nonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}
