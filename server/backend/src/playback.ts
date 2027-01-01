import { PLAYBACK_CLIENT_PROFILES, type PlaybackClientId } from "./playback-clients.js";
import { ApiError } from "./errors.js";
import type {
  PlaybackAudioTrack,
  PlaybackItem,
  PlaybackNextEpisode,
  PlaybackQuality,
  PlaybackQualityOption,
  PlaybackReport,
  PlaybackSubtitle,
  PlaybackTrickplay,
} from "./schemas/playback.js";
import type {
  JellyfinItem,
  JellyfinMediaSource,
  JellyfinMediaStream,
  JellyfinTrickplayInfo,
  PlaybackInfoResponse,
  PlaybackProgressInfo,
  PlaybackStartInfo,
  PlaybackStopInfo,
} from "./upstream/jellyfin.js";

export interface QualityTranscodeCaps {
  height: number;
  bitrate: number;
}

/**
 * Transcode presets offered in the player. `max` is the original file: direct
 * play when the browser can decode it, otherwise today's source-bitrate
 * transcode. The other tiers cap both resolution and bitrate; Jellyfin scales
 * down during the H.264 encode it already does.
 */
export const QUALITY_PRESETS: Record<
  PlaybackQuality,
  { label: string; maxHeight?: number; bitrate?: number }
> = {
  max: { label: "Max" },
  high: { label: "High", maxHeight: 1080, bitrate: 10_000_000 },
  medium: { label: "Medium", maxHeight: 720, bitrate: 5_000_000 },
  low: { label: "Low", maxHeight: 480, bitrate: 2_000_000 },
};

const DEFAULT_SOURCE_BITRATE = 8_000_000;
const MIN_TRANSCODE_BITRATE = 1_000_000;
const MAX_TRANSCODE_BITRATE = 20_000_000;
const MIN_TRANSCODE_HEIGHT = 240;
const MAX_TRANSCODE_HEIGHT = 2160;

/** Jellyfin stream indexes a stream is built from. */
export interface PlaybackTracks {
  audio?: number;
  /** Image subtitle track to burn into the picture. */
  subtitle?: number;
}

export interface PlaybackReportBodies {
  start: PlaybackStartInfo;
  progress: PlaybackProgressInfo;
  stop: PlaybackStopInfo;
}

const DIRECT_CONTAINERS = new Set(["mp4", "m4v", "mov", "webm"]);
const DIRECT_VIDEO_CODECS = new Set(["h264", "avc1", "vp8", "vp9", "av1"]);
const DIRECT_AUDIO_CODECS = new Set([
  "aac",
  "mp3",
  "opus",
  "vorbis",
  "flac",
  "pcm",
]);

/** Build the same-origin URL the browser puts on `<video src>`. */
export function playbackStreamPath(
  itemId: string,
  mediaSourceId?: string,
  playSessionId?: string,
): string {
  const params = new URLSearchParams();
  if (mediaSourceId) {
    params.set("mediaSourceId", mediaSourceId);
  }
  if (playSessionId) {
    params.set("playSessionId", playSessionId);
  }
  const suffix = params.size > 0 ? `?${params.toString()}` : "";
  return `/api/playback/items/${encodeURIComponent(itemId)}/stream${suffix}`;
}

/** Same-origin URL that saves the original file rather than a transcode. */
export function playbackDownloadPath(
  itemId: string,
  mediaSourceId?: string,
): string {
  const params = new URLSearchParams();
  if (mediaSourceId) {
    params.set("mediaSourceId", mediaSourceId);
  }
  const suffix = params.size > 0 ? `?${params.toString()}` : "";
  return `/api/playback/items/${encodeURIComponent(itemId)}/download${suffix}`;
}

/** Same-origin HLS manifest URL used when the source needs transcoding. */
export function playbackHlsPath(
  itemId: string,
  mediaSourceId?: string,
  playSessionId?: string,
  quality?: PlaybackQuality,
  tracks: PlaybackTracks = {},
  direct?: string,
  client: PlaybackClientId = "web",
): string {
  const params = new URLSearchParams();
  if (mediaSourceId) {
    params.set("mediaSourceId", mediaSourceId);
  }
  if (playSessionId) {
    params.set("playSessionId", playSessionId);
  }
  if (quality && quality !== "max") {
    params.set("quality", quality);
  }
  if (tracks.audio !== undefined) {
    params.set("audio", String(tracks.audio));
  }
  if (tracks.subtitle !== undefined) {
    params.set("subtitle", String(tracks.subtitle));
  }
  if (client !== "web") params.set("client", client);
  if (direct) {
    params.set("direct", direct);
  }
  const suffix = params.size > 0 ? `?${params.toString()}` : "";
  return `/api/playback/items/${encodeURIComponent(itemId)}/hls.m3u8${suffix}`;
}

/** Subtitle codecs Jellyfin can convert to WebVTT. */
const TEXT_SUBTITLE_CODECS: Record<string, true> = {
  subrip: true,
  srt: true,
  ass: true,
  ssa: true,
  webvtt: true,
  vtt: true,
  mov_text: true,
  text: true,
};

/**
 * Image subtitle codecs, which have to be burned into a transcode. Jellyfin
 * reports its own names (`PGSSUB`); the ffmpeg names are there for safety.
 */
const IMAGE_SUBTITLE_CODECS: Record<string, true> = {
  pgssub: true,
  hdmv_pgs_subtitle: true,
  dvdsub: true,
  dvd_subtitle: true,
  dvbsub: true,
  dvb_subtitle: true,
};

function isImageSubtitle(stream: JellyfinMediaStream): boolean {
  return (
    stream.Type === "Subtitle" &&
    IMAGE_SUBTITLE_CODECS[stream.Codec?.toLowerCase() ?? ""] === true
  );
}

/**
 * The tracks to build a stream from. Always names an audio track when it can:
 * without an index Jellyfin takes the first one, not the file's default.
 */
export function resolveTracks(
  source: JellyfinMediaSource | undefined,
  requested: PlaybackTracks = {},
): PlaybackTracks {
  const streams = source?.MediaStreams ?? [];
  const audio = streams.filter(
    (stream) => stream.Type === "Audio" && stream.Index !== undefined,
  );
  if (
    requested.audio !== undefined &&
    !audio.some((stream) => stream.Index === requested.audio)
  ) {
    throw new ApiError(400, "invalid_track", "This file has no such audio track");
  }
  if (
    requested.subtitle !== undefined &&
    !streams.some((stream) => stream.Index === requested.subtitle && isImageSubtitle(stream))
  ) {
    throw new ApiError(400, "invalid_track", "This file has no such image subtitle track");
  }
  const tracks: PlaybackTracks = {};
  assignIfDefined(
    tracks,
    "audio",
    requested.audio ?? (audio.find((stream) => stream.IsDefault) ?? audio[0])?.Index,
  );
  assignIfDefined(tracks, "subtitle", requested.subtitle);
  return tracks;
}

/**
 * Whether the original file plays these tracks by itself. Browsers play a
 * file's first audio track and offer no dependable way to pick another.
 */
export function tracksAllowDirectPlay(
  source: JellyfinMediaSource | undefined,
  tracks: PlaybackTracks,
): boolean {
  const first = source?.MediaStreams?.find(
    (stream) => stream.Type === "Audio" && stream.IsExternal !== true,
  );
  return tracks.subtitle === undefined && tracks.audio === first?.Index;
}

/** Same-origin WebVTT proxy URL for one subtitle stream. */
export function subtitleTrackPath(
  itemId: string,
  mediaSourceId: string,
  index: number,
): string {
  const params = new URLSearchParams({ mediaSourceId });
  return `/api/playback/items/${encodeURIComponent(itemId)}/subtitles/${index}?${params.toString()}`;
}

function sourceBitrate(source: JellyfinMediaSource | undefined): number {
  const video = source?.MediaStreams?.find((stream) => stream.Type === "Video");
  return Math.round(
    source?.Bitrate ?? video?.BitRate ?? DEFAULT_SOURCE_BITRATE,
  );
}

/** Caps the original file needs when the browser cannot direct-play it. */
function sourceTranscodeCaps(
  source: JellyfinMediaSource | undefined,
): QualityTranscodeCaps {
  const video = source?.MediaStreams?.find((stream) => stream.Type === "Video");
  return {
    height: clamp(
      Math.round(video?.Height ?? 1080),
      MIN_TRANSCODE_HEIGHT,
      MAX_TRANSCODE_HEIGHT,
    ),
    bitrate: clamp(
      sourceBitrate(source),
      MIN_TRANSCODE_BITRATE,
      MAX_TRANSCODE_BITRATE,
    ),
  };
}

/**
 * Effective transcode caps for a preset. Presets never exceed the source, so a
 * 10 Mbps tier on a 3 Mbps file encodes at 3 Mbps and a 1080p tier on a 720p
 * file stays at 720p.
 */
export function qualityTranscodeCaps(
  source: JellyfinMediaSource | undefined,
  quality: PlaybackQuality = "max",
): QualityTranscodeCaps {
  const base = sourceTranscodeCaps(source);
  const preset = QUALITY_PRESETS[quality];
  if (preset.maxHeight === undefined || preset.bitrate === undefined) {
    return base;
  }
  return {
    height: clamp(
      Math.min(preset.maxHeight, base.height),
      MIN_TRANSCODE_HEIGHT,
      MAX_TRANSCODE_HEIGHT,
    ),
    bitrate: clamp(
      Math.min(preset.bitrate, base.bitrate),
      MIN_TRANSCODE_BITRATE,
      MAX_TRANSCODE_BITRATE,
    ),
  };
}

/**
 * Presets worth offering: `max` plus every tier strictly lighter than the
 * source. A source already below the smallest tier gets no picker.
 */
export function availablePlaybackQualities(
  source: JellyfinMediaSource | undefined,
): PlaybackQualityOption[] {
  const originalBitrate = sourceBitrate(source);
  const options: PlaybackQualityOption[] = [
    { id: "max", label: QUALITY_PRESETS.max.label, detail: "Original quality" },
  ];
  for (const id of ["high", "medium", "low"] as const) {
    const preset = QUALITY_PRESETS[id];
    if (preset.bitrate === undefined || preset.bitrate >= originalBitrate) {
      continue;
    }
    options.push({
      id,
      label: preset.label,
      detail: formatQualityDetail(qualityTranscodeCaps(source, id)),
    });
  }
  return options;
}

function formatQualityDetail(caps: QualityTranscodeCaps): string {
  const mbps = caps.bitrate / 1_000_000;
  const bitrate = Number.isInteger(mbps) ? String(mbps) : mbps.toFixed(1);
  return `${caps.height}p · ${bitrate} Mbps`;
}

/**
 * Pick the first episode after the current `(season, episode)`. Season 0
 * specials stay in their own season; a special never rolls into season 1.
 */
export function pickNextEpisode(
  episodes: JellyfinItem[],
  current: { id?: string; seasonNumber?: number; episodeNumber?: number },
): PlaybackNextEpisode | undefined {
  const currentSeason = current.seasonNumber;
  const currentEpisode = current.episodeNumber;
  if (
    currentSeason === undefined ||
    currentEpisode === undefined ||
    !Number.isInteger(currentSeason) ||
    !Number.isInteger(currentEpisode)
  ) {
    return undefined;
  }

  const specialsOnly = currentSeason === 0;
  const byCode = new Map<string, PlaybackNextEpisode>();
  for (const episode of episodes) {
    if (episode.Type !== undefined && episode.Type !== "Episode") {
      continue;
    }
    if (!episode.Id || !episode.Name) {
      continue;
    }
    const season = episode.ParentIndexNumber;
    const number = episode.IndexNumber;
    if (
      season === undefined ||
      number === undefined ||
      !Number.isInteger(season) ||
      !Number.isInteger(number)
    ) {
      continue;
    }
    if (specialsOnly ? season !== 0 : season === 0) {
      continue;
    }
    const key = `${season}:${number}`;
    if (!byCode.has(key)) {
      byCode.set(key, {
        id: episode.Id,
        name: episode.Name,
        seasonNumber: season,
        episodeNumber: number,
      });
    }
  }

  const ordered = [...byCode.values()].sort(
    (a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber,
  );
  return ordered.find(
    (episode) =>
      episode.seasonNumber > currentSeason ||
      (episode.seasonNumber === currentSeason &&
        episode.episodeNumber > currentEpisode),
  );
}

const MATROSKA_CONTAINERS = new Set(["mkv", "matroska"]);
const MP4_CONTAINERS = new Set(["mp4", "m4v", "mov"]);
const HEVC_PROFILES: Record<string, string> = { main: "main", "main 10": "main10" };
/** 8-bit 4:2:0 profiles. Browsers do not decode High 10 and above. */
const MKV_H264_PROFILES = new Set(["constrained baseline", "baseline", "main", "high"]);

/** 10-bit H.264 (Hi10P) is common in anime, and no browser decodes it. */
function isHighBitDepthH264(stream: JellyfinMediaStream): boolean {
  const codec = stream.Codec?.toLowerCase();
  return (
    (codec === "h264" || codec === "avc1") &&
    ((stream.BitDepth ?? 8) > 8 || /^high (?:10|4:)/i.test(stream.Profile ?? ""))
  );
}

/**
 * Name of the optional format a video stream needs the browser to support, as
 * sent in the `direct` query parameter. Undefined when no browser is expected
 * to play it. Keep the names in step with `playback-support.ts` in the frontend.
 */
function directPlayFormat(
  containers: string[],
  stream: JellyfinMediaStream,
): string | undefined {
  const codec = stream.Codec?.toLowerCase();
  const profile = stream.Profile?.toLowerCase() ?? "";
  const matroska = containers.some((container) => MATROSKA_CONTAINERS.has(container));
  if (codec === "h264") {
    return matroska && MKV_H264_PROFILES.has(profile) ? "mkv-h264" : undefined;
  }
  const hevcProfile = HEVC_PROFILES[profile];
  if (codec !== "hevc" || !hevcProfile || stream.VideoRangeType === "DOVI") {
    return undefined;
  }
  if (matroska) {
    return `mkv-hevc-${hevcProfile}`;
  }
  const tag = stream.CodecTag?.toLowerCase();
  return containers.some((container) => MP4_CONTAINERS.has(container)) &&
    (tag === "hvc1" || tag === "hev1")
    ? `mp4-${tag}-${hevcProfile}`
    : undefined;
}

/**
 * Jellyfin's direct-play flag only means the server can serve the original
 * file. It does not mean a browser can decode it (for example HEVC video with
 * AC3 audio inside an MKV). Only use direct play for containers/codecs that
 * browsers reliably support, plus the optional `formats` this browser reported.
 *
 * Audio is always checked here: browsers play a file with an unsupported audio
 * track silently, without an error the player could react to.
 */
export function canBrowserDirectPlay(
  source: JellyfinMediaSource | undefined,
  formats: ReadonlySet<string> = new Set(),
): boolean {
  if (!source || source.SupportsDirectPlay !== true) {
    return false;
  }

  const containers = (source.Container ?? "")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  const commonContainer =
    containers.length === 0 ||
    containers.some((container) => DIRECT_CONTAINERS.has(container));

  const streams = source.MediaStreams ?? [];
  if (streams.length === 0) {
    // Older Jellyfin responses may omit streams; trust SupportsDirectPlay.
    return commonContainer;
  }

  const video = streams.filter((stream) => stream.Type === "Video");
  const audio = streams.filter((stream) => stream.Type === "Audio");
  if (video.length === 0) {
    return false;
  }

  return (
    video.every((stream) => {
      if (isHighBitDepthH264(stream)) {
        return false;
      }
      if (
        commonContainer &&
        stream.Codec !== undefined &&
        DIRECT_VIDEO_CODECS.has(stream.Codec.toLowerCase())
      ) {
        return true;
      }
      const format = directPlayFormat(containers, stream);
      return format !== undefined && formats.has(format);
    }) &&
    audio.every(
      (stream) =>
        stream.Codec !== undefined &&
        DIRECT_AUDIO_CODECS.has(stream.Codec.toLowerCase()),
    )
  );
}

export function canDirectPlay(
  source: JellyfinMediaSource | undefined,
  client: PlaybackClientId = "web",
): boolean {
  if (!source || source.SupportsDirectPlay !== true) {
    return false;
  }
  const profile = PLAYBACK_CLIENT_PROFILES[client].directPlay;

  const containers = (source.Container ?? "")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (
    containers.length > 0 &&
    !containers.some((container) => profile.containers.has(container))
  ) {
    return false;
  }

  const streams = source.MediaStreams ?? [];
  if (streams.length === 0) {
    // Older Jellyfin responses may omit streams; trust SupportsDirectPlay.
    return true;
  }

  const video = streams.filter((stream) => stream.Type === "Video");
  const audio = streams.filter((stream) => stream.Type === "Audio");
  if (video.length === 0) {
    return false;
  }

  return (
    video.every((stream) => {
      const codec = stream.Codec?.toLowerCase();
      if (!codec || !profile.videoCodecs.has(codec)) return false;
      // AVPlayer's MP4 pipeline only decodes hvc1 sample entries; hev1 stores
      // parameter sets in-band and plays audio with no picture.
      if (client !== "web" && (codec === "hevc" || codec === "h265")) {
        const tag = stream.CodecTag?.toLowerCase();
        if (tag !== undefined && tag !== "hvc1") return false;
      }
      return true;
    }) &&
    audio.every(
      (stream) =>
        stream.Codec !== undefined &&
        profile.audioCodecs.has(stream.Codec.toLowerCase()),
    )
  );
}

type HlsCopyCodec = "hevc" | "vp9" | "av1";

/**
 * Video codec Jellyfin can copy into HLS while audio is converted, when the
 * browser advertised a decoder for it. Undefined when the stream must be
 * re-encoded to H.264.
 */
function hlsCopyStreamCodec(
  stream: JellyfinMediaStream,
  formats: ReadonlySet<string>,
): HlsCopyCodec | undefined {
  if (stream.VideoRangeType === "DOVI") {
    return undefined;
  }
  const codec = stream.Codec?.toLowerCase();
  const profile = stream.Profile?.toLowerCase() ?? "";
  if (codec === "hevc") {
    const hevcProfile = HEVC_PROFILES[profile];
    if (
      !hevcProfile ||
      (!formats.has(`mp4-hvc1-${hevcProfile}`) &&
        !formats.has(`mp4-hev1-${hevcProfile}`))
    ) {
      return undefined;
    }
    return "hevc";
  }
  if (codec === "vp9") {
    const bitDepth = stream.BitDepth ?? 8;
    const knownProfile =
      profile === "" ||
      (profile === "profile 0" && bitDepth === 8) ||
      (profile === "profile 2" && bitDepth === 10);
    if (
      (bitDepth !== 8 && bitDepth !== 10) ||
      !knownProfile ||
      !formats.has(`hls-vp9-${bitDepth}`)
    ) {
      return undefined;
    }
    return "vp9";
  }
  if (codec === "av1") {
    const bitDepth = stream.BitDepth ?? 8;
    if (
      (bitDepth !== 8 && bitDepth !== 10) ||
      (profile !== "" && profile !== "main") ||
      !formats.has(`hls-av1-${bitDepth}`)
    ) {
      return undefined;
    }
    return "av1";
  }
  return undefined;
}

/**
 * Video codec to copy into HLS for this source, or undefined to transcode to
 * H.264. Burned subtitles and non-max quality force a re-encode.
 */
function hlsCopyCodec(
  source: JellyfinMediaSource | undefined,
  quality: PlaybackQuality,
  tracks: PlaybackTracks,
  formats: ReadonlySet<string>,
): HlsCopyCodec | undefined {
  if (!source || quality !== "max" || tracks.subtitle !== undefined) {
    return undefined;
  }
  const video = (source.MediaStreams ?? []).filter(
    (stream) => stream.Type === "Video",
  );
  if (video.length === 0) {
    return undefined;
  }
  let copyCodec: HlsCopyCodec | undefined;
  for (const stream of video) {
    const codec = hlsCopyStreamCodec(stream, formats);
    if (!codec || (copyCodec !== undefined && codec !== copyCodec)) {
      return undefined;
    }
    copyCodec = codec;
  }
  return copyCodec;
}

/**
 * Build the upstream Jellyfin stream URL the backend proxies. Concatenate
 * instead of using `new URL("/...")` so a base path survives. The URL never
 * leaves the server; the client authenticates with headers.
 */
export function buildJellyfinStreamUrl(
  baseUrl: string,
  itemId: string,
  mediaSourceId: string | undefined,
  playSessionId: string | undefined,
): string {
  const params = new URLSearchParams({ static: "true" });
  if (mediaSourceId) {
    params.set("mediaSourceId", mediaSourceId);
  }
  if (playSessionId) {
    params.set("playSessionId", playSessionId);
  }
  return `${baseUrl}/Videos/${encodeURIComponent(itemId)}/stream?${params.toString()}`;
}

/**
 * Build the upstream Jellyfin HLS manifest URL. Explicit codec/bitrate
 * parameters are required; without them Jellyfin picks its tiny default
 * transcode profile. The URL is fetched server-side and never handed out.
 *
 * Jellyfin copies video that already fits the request instead of encoding it.
 * "h264" alone also fits 10-bit H.264, which browsers cannot decode, so name the
 * profiles they can. The first one is what Jellyfin encodes to. A copyable
 * HEVC/VP9/AV1 stream the browser advertised is offered after h264, which
 * remains the fallback transcode; copied streams ship in fMP4.
 */
export function buildJellyfinHlsUrl(
  baseUrl: string,
  itemId: string,
  source: JellyfinMediaSource | undefined,
  playSessionId: string | undefined,
  quality: PlaybackQuality = "max",
  tracks: PlaybackTracks = {},
  formats: ReadonlySet<string> = new Set(),
  client: PlaybackClientId = "web",
  includeSubtitles = true,
): string {
  const { height: maxHeight, bitrate: videoBitrate } = qualityTranscodeCaps(
    source,
    quality,
  );
  const hls = PLAYBACK_CLIENT_PROFILES[client].hls;
  const copy = hls.copyAtMax && quality === "max" && tracks.subtitle === undefined;
  const copyCodec = client === "web" ? hlsCopyCodec(source, quality, tracks, formats) : undefined;

  const params = new URLSearchParams({
    VideoCodec: copy ? hls.videoCodecs : copyCodec ? `h264,${copyCodec}` : "h264",
    // Jellyfin reads per-codec options only from keys that start in lower case.
    "h264-profile": "high,main,baseline,constrainedbaseline,constrainedhigh,progressivehigh",
    "h264-videobitdepth": "8",
    AudioCodec: hls.audioCodecs,
    MaxAudioChannels: String(hls.maxAudioChannels),
    AudioBitrate: String(hls.audioBitrate),
    MaxHeight: String(maxHeight),
    VideoBitrate: String(videoBitrate),
    SegmentContainer: copyCodec ? "mp4" : hls.segmentContainer,
  });
  if (copy) {
    params.delete("MaxHeight");
    params.set("AllowVideoStreamCopy", "true");
    params.set("AllowAudioStreamCopy", "true");
    params.set("VideoBitrate", String(Math.max(sourceBitrate(source), MIN_TRANSCODE_BITRATE)));
  }
  if (includeSubtitles && hls.subtitlesInManifest && tracks.subtitle === undefined) {
    params.set("EnableSubtitlesInManifest", "true");
    params.set("SubtitleMethod", "Hls");
  }
  if (source?.Id) {
    params.set("MediaSourceId", source.Id);
  }
  if (playSessionId) {
    params.set("PlaySessionId", playSessionId);
  }
  if (tracks.audio !== undefined) {
    params.set("AudioStreamIndex", String(tracks.audio));
  }
  if (tracks.subtitle !== undefined) {
    // Jellyfin never copies the video while it burns subtitles in.
    params.set("SubtitleStreamIndex", String(tracks.subtitle));
    params.set("SubtitleMethod", "Encode");
  }
  return `${baseUrl}/Videos/${encodeURIComponent(itemId)}/master.m3u8?${params.toString()}`;
}

/**
 * Repoint every URI in a Jellyfin HLS playlist at the same-origin asset proxy.
 * Relative and absolute URIs are both resolved against `upstreamUrl`; anything
 * outside `<basePath>/Videos/<itemId>/` is left untouched.
 */
export function rewriteHlsPlaylist(
  playlist: string,
  itemId: string,
  upstreamUrl: string,
  jellyfinBaseUrl: string,
): string {
  const basePath = new URL(jellyfinBaseUrl).pathname.replace(/\/+$/, "");
  const prefix = `${basePath}/Videos/${encodeURIComponent(itemId)}/`;
  const rewrite = (uri: string): string => {
    let resolved: URL;
    try {
      resolved = new URL(uri, upstreamUrl);
    } catch {
      return uri;
    }
    if (!resolved.pathname.startsWith(prefix)) {
      return uri;
    }
    for (const name of [...resolved.searchParams.keys()]) {
      if (isCredentialParam(name)) {
        resolved.searchParams.delete(name);
      }
    }
    const search =
      resolved.searchParams.size > 0 ? `?${resolved.searchParams.toString()}` : "";
    const asset = resolved.pathname.slice(prefix.length);
    return `/api/playback/items/${encodeURIComponent(itemId)}/jellyfin/${asset}${search}`;
  };
  return playlist
    .split(/\r?\n/)
    .map((line) =>
      line.startsWith("#")
        ? line.replace(/URI="([^"]*)"/g, (_match, uri: string) => `URI="${rewrite(uri)}"`)
        : line.trim() === ""
          ? line
          : rewrite(line.trim()),
    )
    .join("\n");
}

/**
 * Jellyfin puts the caller's token in the URIs it writes into playlists, and
 * not always under the same name: `api_key` on variants, `ApiKey` on subtitle
 * renditions. Churn adds the token itself when it proxies, so none of these
 * may reach the client.
 */
const CREDENTIAL_PARAMS = new Set(["api_key", "apikey", "x-emby-token", "x-mediabrowser-token"]);

function isCredentialParam(name: string): boolean {
  return CREDENTIAL_PARAMS.has(name.toLowerCase());
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function pickMediaSource(
  info: PlaybackInfoResponse,
): { source?: JellyfinMediaSource; playSessionId?: string; directPlay: boolean } {
  const source =
    info.MediaSources?.find((candidate) => Boolean(candidate.Id)) ??
    info.MediaSources?.[0];
  return {
    source,
    playSessionId: info.PlaySessionId,
    directPlay: source?.SupportsDirectPlay === true,
  };
}

function trackLabel(stream: JellyfinMediaStream): string {
  return (
    stream.DisplayTitle || stream.Title || stream.Language || `Track ${stream.Index ?? "?"}`
  );
}

function mapAudioTracks(source: JellyfinMediaSource | undefined): PlaybackAudioTrack[] {
  const tracks: PlaybackAudioTrack[] = [];
  for (const stream of source?.MediaStreams ?? []) {
    if (stream.Type !== "Audio" || stream.Index === undefined) {
      continue;
    }
    const track: PlaybackAudioTrack = {
      index: stream.Index,
      label: trackLabel(stream),
      default: stream.IsDefault === true,
    };
    assignIfDefined(track, "title", stream.Title || undefined);
    assignIfDefined(track, "language", stream.Language || undefined);
    assignIfDefined(track, "channels", stream.Channels);
    tracks.push(track);
  }
  return tracks;
}

/** Subtitle streams the player can overlay (text) or have burned in (images). */
function mapSubtitles(
  itemId: string,
  source: JellyfinMediaSource | undefined,
): PlaybackSubtitle[] {
  if (!source?.Id) {
    return [];
  }
  const tracks: PlaybackSubtitle[] = [];
  for (const stream of source.MediaStreams ?? []) {
    if (
      stream.Type !== "Subtitle" ||
      stream.Index === undefined ||
      stream.Codec === undefined
    ) {
      continue;
    }
    const burnIn = isImageSubtitle(stream);
    if (!burnIn && TEXT_SUBTITLE_CODECS[stream.Codec.toLowerCase()] !== true) {
      continue;
    }
    const track: PlaybackSubtitle = {
      index: stream.Index,
      label: trackLabel(stream),
      forced: stream.IsForced === true,
      burnIn,
    };
    if (!burnIn) {
      track.url = subtitleTrackPath(itemId, source.Id, stream.Index);
    }
    if (stream.Title) {
      track.title = stream.Title;
    }
    if (stream.Language) {
      track.language = stream.Language;
    }
    tracks.push(track);
  }
  return tracks;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function selectTrickplay(
  item: JellyfinItem,
  mediaSourceId: string | undefined,
): PlaybackTrickplay | undefined {
  if (!mediaSourceId) {
    return undefined;
  }
  const entries = item.Trickplay?.[mediaSourceId];
  if (!entries) {
    return undefined;
  }
  const widths: Array<{ width: number; info: JellyfinTrickplayInfo }> = [];
  for (const [key, info] of Object.entries(entries)) {
    if (!/^[0-9]+$/.test(key)) {
      continue;
    }
    const width = Number(key);
    if (isPositiveInteger(width)) {
      widths.push({ width, info });
    }
  }
  widths.sort((a, b) => a.width - b.width);
  const selected =
    widths.find((candidate) => candidate.width >= 320) ??
    widths[widths.length - 1];
  if (!selected) {
    return undefined;
  }
  const { width, info } = selected;
  if (
    !isPositiveInteger(info.Width) ||
    !isPositiveInteger(info.Height) ||
    !isPositiveInteger(info.TileWidth) ||
    !isPositiveInteger(info.TileHeight) ||
    !isPositiveInteger(info.ThumbnailCount) ||
    !isPositiveInteger(info.Interval)
  ) {
    return undefined;
  }
  return {
    width,
    height: info.Height,
    tileWidth: info.TileWidth,
    tileHeight: info.TileHeight,
    intervalMs: info.Interval,
    thumbnailCount: info.ThumbnailCount,
  };
}

export function mapPlaybackItem(
  item: JellyfinItem,
  source: JellyfinMediaSource | undefined,
  playSessionId: string | undefined,
  streamUrl: string,
  directPlay = canBrowserDirectPlay(source),
  quality: PlaybackQuality = "max",
  tracks: PlaybackTracks = resolveTracks(source),
  client: PlaybackClientId = "web",
): PlaybackItem | null {
  if (
    !item.Id ||
    !item.Name ||
    (item.Type !== "Movie" && item.Type !== "Episode")
  ) {
    return null;
  }

  const itemId = item.Id;
  const tag = item.ImageTags?.Primary;
  const playback: PlaybackItem = {
    id: itemId,
    type: item.Type,
    name: item.Name,
    streamUrl,
    downloadUrl: playbackDownloadPath(itemId, source?.Id),
    client,
    directPlay,
    playbackMethod: directPlay ? "direct" : "hls",
    quality,
    qualities: availablePlaybackQualities(source),
    audioTracks: mapAudioTracks(source),
    // Churn Home decodes a required WebVTT URL. Image subtitles are web-only.
    subtitles: mapSubtitles(itemId, source).filter((track) => client !== "tvos" || track.url !== undefined),
    trickplay: selectTrickplay(item, source?.Id),
  };
  assignIfDefined(playback, "audioTrack", tracks.audio);
  assignIfDefined(playback, "burnedSubtitle", tracks.subtitle);

  assignIfDefined(playback, "seriesName", item.SeriesName);
  assignIfDefined(playback, "seriesId", item.SeriesId);
  assignIfDefined(playback, "seasonNumber", item.ParentIndexNumber);
  assignIfDefined(playback, "episodeNumber", item.IndexNumber);
  assignIfDefined(playback, "year", item.ProductionYear);
  assignIfDefined(playback, "officialRating", item.OfficialRating);
  assignIfDefined(playback, "premiereDate", item.PremiereDate);
  assignIfDefined(playback, "overview", item.Overview);
  assignIfDefined(playback, "runtimeTicks", item.RunTimeTicks);
  assignIfDefined(
    playback,
    "positionTicks",
    item.UserData?.PlaybackPositionTicks,
  );
  assignIfDefined(playback, "played", item.UserData?.Played);
  assignIfDefined(
    playback,
    "imageUrl",
    tag
      ? `/api/library/images/${encodeURIComponent(item.Id)}?tag=${encodeURIComponent(tag)}`
      : undefined,
  );
  assignIfDefined(playback, "playSessionId", playSessionId);
  assignIfDefined(playback, "mediaSourceId", source?.Id);

  return playback;
}

export function playbackReportBodies(
  itemId: string,
  input: PlaybackReport,
): PlaybackReportBodies {
  const base = {
    ItemId: itemId,
    MediaSourceId: input.mediaSourceId,
    PlaySessionId: input.playSessionId,
    PositionTicks: input.positionTicks,
    CanSeek: true,
    IsMuted: false,
    // HLS sessions are Jellyfin transcodes; saying DirectPlay would make the
    // dashboard claim the original file is being streamed.
    PlayMethod: (input.playbackMethod === "hls"
      ? "Transcode"
      : "DirectPlay") as "DirectPlay" | "Transcode",
  };
  const isPaused = input.isPaused ?? false;

  return {
    start: { ...base, IsPaused: isPaused },
    progress: { ...base, IsPaused: isPaused },
    stop: {
      ItemId: itemId,
      MediaSourceId: input.mediaSourceId,
      PlaySessionId: input.playSessionId,
      PositionTicks: input.positionTicks,
      Failed: false,
    },
  };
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
