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

const B = "(?:^|[^a-z0-9])";
const E = "(?:[^a-z0-9]|$)";
const token = (body: string): RegExp => new RegExp(`${B}(?:${body})${E}`);

const H264 = token("x[ .]?264|h[ .]?264|avc");
const HEVC = token("x[ .]?265|h[ .]?265|hevc");
const TEN_BIT = token("10[ .-]?bit|hi10p?");
const INCOMPATIBLE_VIDEO = token("av1|xvid|divx|mpeg[ .-]?2|vc[ .-]?1");
const DOLBY_VISION = token("dv|dovi|dolby[ .]?vision");
const REMUX = token("remux");
const HARD_AUDIO = token("dts(?:[ .-]?(?:hd|ma|x|es))?|truehd");

/** Rank a release name: lower plays directly more reliably. */
export function releasePlaybackRank(title: string | undefined): PlaybackRank {
  if (!title) {
    return PLAYBACK_RANK.unknown;
  }
  const name = title.toLowerCase();
  const h264 = H264.test(name);
  const hevc = HEVC.test(name);

  if (INCOMPATIBLE_VIDEO.test(name)) {
    return PLAYBACK_RANK.unlikely;
  }
  // 10-bit is fine for HEVC; 10-bit H.264 (Hi10P) has no hardware decoder.
  if (h264 && !hevc && TEN_BIT.test(name)) {
    return PLAYBACK_RANK.unlikely;
  }
  // Disc remuxes with Dolby Vision are usually profile 7, which Apple devices
  // cannot play directly. Web releases use profiles 5 and 8, which they can.
  if (DOLBY_VISION.test(name) && REMUX.test(name)) {
    return PLAYBACK_RANK.unlikely;
  }
  if (!h264 && !hevc) {
    return PLAYBACK_RANK.unknown;
  }
  return HARD_AUDIO.test(name) ? PLAYBACK_RANK.audioConversion : PLAYBACK_RANK.likely;
}
