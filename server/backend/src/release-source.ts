/**
 * Where a release came from: a disc, a streaming service, TV, or a recording
 * made in a cinema. Camcorder and telesync copies look like any other 1080p
 * result by resolution and seeders alone, so callers (the dashboard picker,
 * churn-cli and the agents driving it) need this spelled out.
 */

export const RELEASE_SOURCES = [
  "cam",
  "telesync",
  "telecine",
  "workprint",
  "screener",
  "dvd",
  "tv",
  "webdl",
  "webrip",
  "bluray",
  "remux",
  "unknown",
] as const;

export type ReleaseSource = (typeof RELEASE_SOURCES)[number];

export interface ReleaseSourceInfo {
  source: ReleaseSource;
  /** Recorded in a cinema (cam, telesync, telecine): poor picture and sound. */
  cam: boolean;
}

const CAM_SOURCES: ReadonlySet<ReleaseSource> = new Set(["cam", "telesync", "telecine"]);

/** The arr's own reading of the release, when it has one. */
export interface ArrQualitySource {
  /** Radarr: cam, telesync, telecine, workprint, dvd, tv, webdl, webrip, bluray. Sonarr: television, web, webRip, dvd, bluray, ... */
  source?: string;
  /** Radarr: remux, brdisk, rawhd, screener, regional. */
  modifier?: string;
}

/**
 * Title tokens, first match wins. Pre-release rips come first: a "1080p HDTS
 * WEB" title is still a telesync. Multi-word forms ("WEB DL", "Blu ray") are
 * matched as joined adjacent tokens.
 */
const TITLE_RULES: ReadonlyArray<readonly [ReleaseSource, ReadonlySet<string>]> = [
  ["cam", new Set(["cam", "hdcam", "camrip", "hqcam"])],
  ["telesync", new Set(["ts", "hdts", "telesync", "pdvd", "hqts", "tsrip"])],
  ["telecine", new Set(["tc", "hdtc", "telecine"])],
  ["workprint", new Set(["workprint"])],
  ["screener", new Set(["scr", "screener", "dvdscr", "bdscr", "webscr", "webscreener"])],
  ["remux", new Set(["remux", "bdremux"])],
  ["bluray", new Set(["bluray", "blurayrip", "bdrip", "brrip", "bdmv", "bd25", "bd50"])],
  ["webrip", new Set(["webrip", "webdlrip"])],
  ["webdl", new Set(["webdl", "web"])],
  ["dvd", new Set(["dvdrip", "dvd", "dvd5", "dvd9"])],
  ["tv", new Set(["hdtv", "pdtv", "tvrip", "sdtv", "dsr"])],
];

/** Classify a release from the arr's parse result, falling back to its title. */
export function releaseSource(title: string, arr?: ArrQualitySource): ReleaseSourceInfo {
  const source = fromArr(arr) ?? fromTitle(title);
  return { source, cam: CAM_SOURCES.has(source) };
}

export function isCamSource(source: ReleaseSource | undefined): boolean {
  return source !== undefined && CAM_SOURCES.has(source);
}

function fromArr(arr: ArrQualitySource | undefined): ReleaseSource | undefined {
  const modifier = arr?.modifier?.toLowerCase();
  if (modifier === "remux") return "remux";
  if (modifier === "screener") return "screener";
  switch (arr?.source?.toLowerCase()) {
    case "cam":
      return "cam";
    case "telesync":
      return "telesync";
    case "telecine":
      return "telecine";
    case "workprint":
      return "workprint";
    case "dvd":
      return "dvd";
    case "tv":
    case "television":
    case "televisionraw":
      return "tv";
    case "webdl":
    case "web":
      return "webdl";
    case "webrip":
      return "webrip";
    case "bluray":
      return "bluray";
    case "blurayraw":
      return "remux";
    default:
      // "unknown" or missing: the title decides.
      return undefined;
  }
}

function fromTitle(title: string): ReleaseSource {
  const tokens = title.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const candidates = new Set(tokens);
  tokens.forEach((token, index) => {
    const next = tokens[index + 1];
    if (next !== undefined) {
      candidates.add(token + next);
    }
  });
  for (const [source, words] of TITLE_RULES) {
    for (const word of words) {
      if (candidates.has(word)) {
        return source;
      }
    }
  }
  return "unknown";
}
