import { seasonRangeFromTitle } from "./activity.js";
import { qualityFromResolution, tokenize, type ParsedReleaseName } from "./release-name.js";
import { releaseSource } from "./release-source.js";

/** Torznab category TV/Anime. */
export const ANIME_CATEGORY = 5070;
/** Bump to make anime searches that already ran pick up changed rules. */
export const ANIME_RULES_VERSION = 1;

/** TV seasons run for ten episodes or more; a direct-to-video series does not. */
const MAX_OVA_EPISODES = 8;

export interface AnimeEpisode {
  seasonNumber: number;
  episodeNumber: number;
  /** Number counted from the first episode of the show. */
  absoluteEpisodeNumber?: number;
}

export interface AnimeSeries {
  title: string;
  year?: number;
  /** Regular seasons; specials are season 0 and not listed. */
  seasons: number[];
  episodes: AnimeEpisode[];
}

export function isAnimeSeries(series: { genres?: string[] }): boolean {
  return (series.genres ?? []).some((genre) => genre.trim().toLowerCase() === "anime");
}

export function isAnimeRelease(categories: unknown): boolean {
  return (
    Array.isArray(categories) &&
    categories.some((category) => (category as { id?: unknown } | null)?.id === ANIME_CATEGORY)
  );
}

/**
 * Read a fansub-style release name against the show and season being searched.
 *
 * Sonarr's parser needs a season number and churn needs its title to be exact.
 * Anime releases often have neither: they carry several names, count episodes
 * from the start of the show, or give no number because there is one season.
 *
 * Returns undefined unless the name clearly belongs to this season. The title
 * must be followed by something that is not part of a name, which is what keeps
 * sequels and spin-offs out ("Dragon Ball Z - 05" is not "Dragon Ball").
 */
export function parseAnimeRelease(
  rawTitle: string,
  series: AnimeSeries,
  seasonNumber: number,
  arrParsed?: ParsedReleaseName,
): ParsedReleaseName | undefined {
  if (seasonNumber < 1) {
    return undefined;
  }
  const body = rawTitle
    .normalize("NFKC")
    // The first bracket is the group: [SubsPlease], 【喵萌奶茶屋】.
    .replace(/^\s*(?:\[[^\]]*\]|【[^】]*】)/, " ")
    .replace(/★[^★]*★/g, " ");
  const range = episodeRange(body);
  const named = range
    ? `${body.slice(0, range.index)} ${EPISODE_MARK} ${body.slice(range.index + range.length)}`
    : body;
  if (!titleMatches(named, series.title) || !yearMatches(body, series, seasonNumber)) {
    return undefined;
  }

  const found = coverage(body, range, series, seasonNumber);
  if (!found) {
    return undefined;
  }
  const quality = qualityFromResolution(resolution(body));
  const fallback =
    arrParsed?.tier !== undefined && arrParsed.quality
      ? { tier: arrParsed.tier, quality: arrParsed.quality }
      : {};
  return {
    title: series.title,
    titleTokens: tokenize(series.title),
    titleAliases: [],
    years: [],
    seasonNumbers: found.seasons,
    episodeNumbers: found.episodes,
    seasonPack: found.episodes.length === 0,
    ...(quality ? { tier: quality.tier, quality: quality.label } : fallback),
    source: arrParsed?.source ?? releaseSource(rawTitle).source,
  };
}

// Titles

/** Stands in for an episode number, so a bare "2" can only mean a sequel. */
const EPISODE_MARK = "xxepisodexx";
/** Words that come and go between spellings of the same title. */
const OPTIONAL_WORDS = new Set(["and", "ova", "oav", "oad", "ona"]);

/** A word that can only come after a title, never inside one. */
const AFTER_TITLE = new RegExp(
  `^(?:${[
    EPISODE_MARK,
    "s\\d{1,3}(?:v\\d)?(?:e\\d+(?:v\\d)?)?",
    "seasons?",
    "\\d{1,2}(?:st|nd|rd|th)",
    "(?:19|20)\\d{2}",
    "\\d{3,4}[pi]",
    "\\d{3,4}x\\d{3,4}",
    "4k|uhd|hdr\\d*|10bit|8bit",
    "bd(?:rip|remux|mv|iso)?|blu|bluray|dvd(?:rip|iso|remux)?|r[1-6]j?|ntsc|pal|iso|remux",
    "web(?:rip|dl)?|hdtv|tvrip|hevc|avc|av1|[xh]26[45]",
    "dual|multi|batch|complete|uncensored",
  ].join("|")})$`,
);

function titleWords(value: string): string[] {
  return tokenize(value).filter((word) => !OPTIONAL_WORDS.has(word));
}

function titleMatches(body: string, title: string): boolean {
  const wanted = titleWords(title);
  if (wanted.length === 0) {
    return false;
  }
  // One release can list several names. A slash may also be part of a title
  // (Fate/Zero), so try each part both split and whole.
  const parts = body.split(/[[\](){}【】|]/);
  const names = [...parts, ...parts.flatMap((part) => (part.includes("/") ? part.split("/") : []))]
    .map(nameWords)
    .filter((words) => words.length > 0);
  if (names.some((words) => sameWords(words, wanted))) {
    return true;
  }

  // "Rurouni Kenshin - Tsuioku Hen / Samurai X: Trust & Betrayal": the show in
  // one name and its full subtitle in another. A one-word subtitle is too weak.
  const colon = title.indexOf(":");
  if (colon < 0) {
    return false;
  }
  const show = titleWords(title.slice(0, colon));
  const subtitle = titleWords(title.slice(colon + 1));
  if (show.length === 0 || subtitle.length < 2) {
    return false;
  }
  return names.some(
    (first, index) =>
      sameWords(first.slice(0, show.length), show) &&
      names.some(
        (second, other) => other !== index && sameWords(second.slice(-subtitle.length), subtitle),
      ),
  );
}

/** The words of one name, up to the first that cannot belong to a title. */
function nameWords(part: string): string[] {
  const words = titleWords(part);
  const end = words.findIndex((word) => AFTER_TITLE.test(word));
  return end < 0 ? words : words.slice(0, end);
}

function sameWords(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((word, index) => word === right[index]);
}

/** A remake shares the title, so a year that disagrees rules a release out. */
function yearMatches(body: string, series: AnimeSeries, seasonNumber: number): boolean {
  const { year } = series;
  if (year === undefined) {
    return true;
  }
  const inTitle = new Set(tokenize(series.title));
  const years = [...body.matchAll(/(?<![\dx])(?:19|20)\d{2}(?![\dxpi])/gi)]
    .map((match) => match[0])
    .filter((value) => !inTitle.has(value))
    .map(Number);
  return (
    years.length === 0 ||
    years.some((value) => Math.abs(value - year) <= 1 || (seasonNumber > 1 && value > year))
  );
}

// Seasons and episodes

interface EpisodeRange {
  first: number;
  last: number;
  index: number;
  length: number;
}

const NUMBER = "(\\d{1,4})(?:v\\d)?";
const TO = "(?:\\s*[-~–&+]\\s*E?(\\d{1,4})(?:v\\d)?)?";
const EPISODE_PATTERNS = [
  // S02E05, S02E05-E08
  new RegExp(`(?<=\\bS\\d{1,3}(?:v\\d)?\\s*)E${NUMBER}${TO}(?!\\d)`, "gi"),
  // OVA 1-4, Episode 5, EP05
  new RegExp(`\\b(?:OVA|OAV|OAD|ONA|Episodes?|EPS?|E)[\\s._]*${NUMBER}${TO}(?![\\dpx])`, "gi"),
  // Title - 05, Title - 01 ~ 12
  new RegExp(`(?<=\\s)-\\s+${NUMBER}${TO}(?=\\s|$|[[(\\]])`, "gi"),
  // [05], [01-12 Fin]
  new RegExp(`(?<=[[(]\\s*)${NUMBER}${TO}(?=\\s*(?:END|Fin)?\\s*[\\])])`, "gi"),
  // Title 1100-1155
  /(?<=\s)(\d{1,4})\s*[-~–]\s*(\d{1,4})(?=\s|$|[[(])/gi,
];

function episodeRange(body: string): EpisodeRange | undefined {
  for (const pattern of EPISODE_PATTERNS) {
    for (const match of body.matchAll(pattern)) {
      const first = Number(match[1]);
      const last = match[2] === undefined ? first : Number(match[2]);
      // "(1998-1999)" and "[1080]" are not episodes.
      const isYear = first >= 1900 && first < 2100;
      const isResolution = first === last && [480, 576, 720, 1080, 2160].includes(first);
      if (first > 0 && last >= first && !isYear && !isResolution) {
        return { first, last, index: match.index, length: match[0].length };
      }
    }
  }
  return undefined;
}

function namedSeasons(body: string): number[] {
  const seasons = new Set(seasonRangeFromTitle(body));
  for (const pattern of [
    /\bS(\d{1,3})(?=\b|E\d|v\d)/gi,
    /\bSeasons?\s*(\d{1,3})\b/gi,
    /\b(\d{1,2})(?:st|nd|rd|th)\s+Season\b/gi,
  ]) {
    for (const match of body.matchAll(pattern)) {
      seasons.add(Number(match[1]));
    }
  }
  return [...seasons].sort((left, right) => left - right);
}

/** Which seasons a release covers; no episodes means all of them. */
interface Coverage {
  seasons: number[];
  episodes: number[];
}

function coverage(
  body: string,
  range: EpisodeRange | undefined,
  series: AnimeSeries,
  seasonNumber: number,
): Coverage | undefined {
  const named = namedSeasons(body);
  const inSeason = series.episodes.filter((episode) => episode.seasonNumber === seasonNumber);
  const onlySeason = series.seasons.length === 1 && series.seasons[0] === seasonNumber;

  if (named.length > 1) {
    return named.includes(seasonNumber) && !range ? { seasons: named, episodes: [] } : undefined;
  }
  if (named.length === 1) {
    const [season] = named as [number];
    if (!range) {
      return season === seasonNumber ? { seasons: named, episodes: [] } : undefined;
    }
    const known = series.episodes.filter((episode) => episode.seasonNumber === season);
    const fits =
      known.length === 0 || known.some((episode) => episode.episodeNumber === range.last);
    if (fits) {
      return season === seasonNumber ? withinSeason(range, inSeason, seasonNumber) : undefined;
    }
    // "Title 1100-1155 S01": an indexer's compatibility option added the S01.
    return season === 1 ? fromAbsolute(range, series, seasonNumber) : undefined;
  }

  // Without a season, an extra can look like the show itself: a film, or the
  // bonus OVA of a TV series. Only a show that is itself that short is an OVA.
  const isFilm = /\b(?:movies?|films?|gekijou?ban|director'?s cut)\b/i.test(body);
  if (isFilm && (!range || range.first === range.last)) {
    return undefined;
  }
  const isOva = /\b(?:OVAs?|OAVs?|OADs?|specials?)\b/i.test(body);
  if (isOva && (!onlySeason || inSeason.length === 0 || inSeason.length > MAX_OVA_EPISODES)) {
    return undefined;
  }
  if (!range) {
    return onlySeason ? { seasons: [seasonNumber], episodes: [] } : undefined;
  }
  return onlySeason
    ? withinSeason(range, inSeason, seasonNumber)
    : fromAbsolute(range, series, seasonNumber);
}

function withinSeason(
  range: EpisodeRange,
  inSeason: AnimeEpisode[],
  seasonNumber: number,
): Coverage | undefined {
  const known = inSeason.map((episode) => episode.episodeNumber);
  if (known.length === 0) {
    return { seasons: [seasonNumber], episodes: numbers(range) };
  }
  const episodes = known.filter((episode) => episode >= range.first && episode <= range.last);
  if (episodes.length === 0) {
    return undefined;
  }
  const whole = known.length > 1 && episodes.length === known.length;
  return {
    seasons: [seasonNumber],
    episodes: whole ? [] : episodes.sort((left, right) => left - right),
  };
}

/** Turn numbers counted from the start of the show into seasons and episodes. */
function fromAbsolute(
  range: EpisodeRange,
  series: AnimeSeries,
  seasonNumber: number,
): Coverage | undefined {
  const covered = series.episodes.filter(
    ({ absoluteEpisodeNumber: absolute, seasonNumber: season }) =>
      season > 0 && absolute !== undefined && absolute >= range.first && absolute <= range.last,
  );
  const inSeason = covered.filter((episode) => episode.seasonNumber === seasonNumber);
  if (inSeason.length === 0) {
    return undefined;
  }
  const total = series.episodes.filter((episode) => episode.seasonNumber === seasonNumber).length;
  const whole = total > 1 && inSeason.length === total;
  const seasons = [...new Set(covered.map((episode) => episode.seasonNumber))].sort(
    (left, right) => left - right,
  );
  if (seasons.length > 1 && !whole) {
    // Part of this season plus part of another has no honest label.
    return undefined;
  }
  return {
    seasons,
    episodes: whole
      ? []
      : inSeason.map((episode) => episode.episodeNumber).sort((left, right) => left - right),
  };
}

function numbers(range: EpisodeRange): number[] {
  return Array.from({ length: range.last - range.first + 1 }, (_, index) => range.first + index);
}

function resolution(body: string): number | undefined {
  const size = /\b\d{3,4}\s*x\s*(\d{3,4})\b/i.exec(body) ?? /\b(\d{3,4})[pi]\b/i.exec(body);
  if (size) {
    return Number(size[1]);
  }
  if (/\b(?:4k|uhd)\b/i.test(body)) {
    return 2160;
  }
  return /\bDVD/i.test(body) ? 480 : undefined;
}
