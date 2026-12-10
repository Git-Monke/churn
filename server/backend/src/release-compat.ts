/**
 * How likely a release is to play directly (without Jellyfin converting it as
 * it plays) on common clients, judged from its name alone.
 *
 * Direct play matters most on Apple TV, iPhone and iPad: a converted stream
 * loses the system player's scrub previews, starts slower and can lose HDR or
 * surround sound. The release name is only a hint (the file itself decides),
 * so this is used to order releases that are otherwise acceptable, never to
 * hide one.
 */
export const PLAYBACK_RANK = {
  /** H.264 or HEVC video, and no audio that usually needs converting. */
  likely: 0,
  /** Video plays directly, but the audio (DTS, TrueHD) usually needs converting. Cheap to fix. */
  audioConversion: 1,
  /** The name says nothing about the video codec. */
  unknown: 2,
  /** Video that usually needs converting: AV1, Xvid/DivX, 10-bit H.264, MPEG-2, VC-1, or a Dolby Vision remux. */
  unlikely: 3,
} as const;

export type PlaybackRank = (typeof PLAYBACK_RANK)[keyof typeof PLAYBACK_RANK];

export interface ReleasePlayback {
  rank: PlaybackRank;
  /**
   * Video format the name states, e.g. `AV1` (usually needs converting) or
   * `HEVC` (plays directly). Absent when the name does not say.
   */
  codec?: string;
  /** Audio that usually needs converting, e.g. `DTS`. Set even when the codec is unknown. */
  audio?: string;
}

const B = "(?:^|[^a-z0-9])";
const E = "(?:[^a-z0-9]|$)";
const token = (body: string): RegExp => new RegExp(`${B}(?:${body})${E}`);

const H264 = token("x[ .]?264|h[ .]?264|avc");
const HEVC = token("x[ .]?265|h[ .]?265|hevc");
const TEN_BIT = token("10[ .-]?bit|hi10p?");
const DOLBY_VISION = token("dv|dovi|dolby[ .]?vision");
const DOLBY_VISION_PROFILE_8 = token("p[ .-]?8(?:[ .-]?(?:1|4))?|profile[ .-]?8");
const REMUX = token("remux");
const TRUEHD = token("truehd");
const DTS = token("dts(?:[ .-]?(?:hd|ma|x|es))?");

/** Codecs with no hardware decoder on Apple devices, with the name to show for each. */
const INCOMPATIBLE_VIDEO: ReadonlyArray<readonly [codec: string, pattern: RegExp]> = [
  ["AV1", token("av1")],
  ["Xvid", token("xvid")],
  ["DivX", token("divx")],
  ["MPEG-2", token("mpeg[ .-]?2")],
  ["VC-1", token("vc[ .-]?1")],
];

/** What the name says about playback, and what it points at when converting. */
export function releasePlayback(title: string | undefined): ReleasePlayback {
  if (!title) {
    return { rank: PLAYBACK_RANK.unknown };
  }
  const name = title.toLowerCase();
  const h264 = H264.test(name);
  const hevc = HEVC.test(name);

  const incompatible = INCOMPATIBLE_VIDEO.find(([, pattern]) => pattern.test(name));
  if (incompatible) {
    return { rank: PLAYBACK_RANK.unlikely, codec: incompatible[0] };
  }
  // 10-bit is fine for HEVC; 10-bit H.264 (Hi10P) has no hardware decoder.
  if (h264 && !hevc && TEN_BIT.test(name)) {
    return { rank: PLAYBACK_RANK.unlikely, codec: "10-bit H.264" };
  }
  // Disc remuxes with Dolby Vision are usually profile 7, which Apple devices
  // cannot play directly. Profiles 5 and 8 can play (8 names itself, often as
  // `DV P8`), so only an unnamed remux is assumed to be profile 7.
  if (DOLBY_VISION.test(name) && REMUX.test(name) && !DOLBY_VISION_PROFILE_8.test(name)) {
    return { rank: PLAYBACK_RANK.unlikely, codec: "Dolby Vision" };
  }
  // Audio is worth naming even when the codec is not: the conversion is real
  // and cheap, and the rank still keeps unknown codecs behind known-good ones.
  const audio = TRUEHD.test(name) ? "TrueHD" : DTS.test(name) ? "DTS" : undefined;
  if (!h264 && !hevc) {
    return audio ? { rank: PLAYBACK_RANK.unknown, audio } : { rank: PLAYBACK_RANK.unknown };
  }
  if (audio) {
    return { rank: PLAYBACK_RANK.audioConversion, audio };
  }
  return { rank: PLAYBACK_RANK.likely, codec: hevc ? "HEVC" : "H.264" };
}

/** Rank a release name: lower plays directly more reliably. */
export function releasePlaybackRank(title: string | undefined): PlaybackRank {
  return releasePlayback(title).rank;
}
