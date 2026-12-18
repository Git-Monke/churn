/**
 * Formats the backend only direct-plays when this browser says it can decode
 * them. The names are the values of the `direct` query parameter; keep them in
 * step with `directPlayFormat` in the backend.
 */
const DIRECT_FORMATS: ReadonlyArray<readonly [name: string, mimeType: string]> = [
  ["mp4-hvc1-main", 'video/mp4; codecs="hvc1.1.6.L120.B0"'],
  ["mp4-hvc1-main10", 'video/mp4; codecs="hvc1.2.4.L120.B0"'],
  ["mp4-hev1-main", 'video/mp4; codecs="hev1.1.6.L120.B0"'],
  ["mp4-hev1-main10", 'video/mp4; codecs="hev1.2.4.L120.B0"'],
  ["mkv-h264", 'video/x-matroska; codecs="avc1.640028,mp4a.40.2"'],
  ["mkv-hevc-main", 'video/x-matroska; codecs="hvc1.1.6.L120.B0,mp4a.40.2"'],
  ["mkv-hevc-main10", 'video/x-matroska; codecs="hvc1.2.4.L120.B0,mp4a.40.2"'],
];

type CanPlayType = (mimeType: string) => string;

/** Names of the formats `canPlayType` accepts. */
export function supportedDirectFormats(canPlayType: CanPlayType): string[] {
  return DIRECT_FORMATS.filter(([, mimeType]) => canPlayType(mimeType) !== "").map(
    ([name]) => name,
  );
}

/**
 * Video codecs Jellyfin can copy into HLS while audio is converted. Tested
 * through MediaSource because the copied video ships in fMP4 segments.
 */
const HLS_COPY_FORMATS: ReadonlyArray<readonly [name: string, mimeType: string]> = [
  ["hls-vp9-8", 'video/mp4; codecs="vp09.00.41.08"'],
  ["hls-vp9-10", 'video/mp4; codecs="vp09.02.41.10"'],
  ["hls-av1-8", 'video/mp4; codecs="av01.0.08M.08"'],
  ["hls-av1-10", 'video/mp4; codecs="av01.0.08M.10"'],
];

/** Names of the HLS copy formats `isTypeSupported` accepts. */
export function supportedHlsCopyFormats(
  isTypeSupported: (mimeType: string) => boolean,
): string[] {
  return HLS_COPY_FORMATS.filter(([, mimeType]) => isTypeSupported(mimeType)).map(
    ([name]) => name,
  );
}

let browserFormats: string[] | undefined;
// Items whose optional stream failed here even though the browser claimed support.
const failedItems = new Set<string>();

/** The `direct` parameter for one item, or undefined to ask for the safe set. */
export function directFormatsParam(itemId: string): string | undefined {
  if (failedItems.has(itemId) || typeof document === "undefined") {
    return undefined;
  }
  if (!browserFormats) {
    const video = document.createElement("video");
    const mseFormats =
      typeof MediaSource === "undefined"
        ? []
        : supportedHlsCopyFormats((mimeType) => MediaSource.isTypeSupported(mimeType));
    browserFormats = [
      ...supportedDirectFormats((mimeType) => video.canPlayType(mimeType)),
      ...mseFormats,
    ];
  }
  return browserFormats.length > 0 ? browserFormats.join(",") : undefined;
}

/**
 * Stop asking for the optional formats for this item until the page reloads.
 * Returns false when that was already done, so a caller never retries forever.
 */
export function disableDirectFormats(itemId: string): boolean {
  if (failedItems.has(itemId)) {
    return false;
  }
  failedItems.add(itemId);
  return true;
}

/**
 * Built-in HLS is only for browsers without MediaSource (iPhone). Desktop Chrome
 * and Safari also report HLS support, but their players keep a few seconds of
 * buffer, so a short network dip stalls them; hls.js buffers minutes.
 */
export function shouldUseNativeHls(canPlayType: CanPlayType, hasMediaSource: boolean): boolean {
  return !hasMediaSource && canPlayType("application/vnd.apple.mpegurl") !== "";
}
