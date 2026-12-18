export interface FullscreenDocumentLike {
  fullscreenElement?: Element | null;
  webkitFullscreenElement?: Element | null;
  exitFullscreen?: () => Promise<void>;
  webkitExitFullscreen?: () => void;
}

export interface FullscreenFrameLike {
  requestFullscreen?: () => Promise<void>;
  webkitRequestFullscreen?: () => void;
}

export interface FullscreenVideoLike {
  webkitEnterFullscreen?: () => void;
  webkitSupportsFullscreen?: boolean;
}

export type FullscreenResult = "frame" | "video" | "exit" | "unavailable";

export function currentFullscreenElement(
  doc: FullscreenDocumentLike = document,
): Element | null {
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

export async function togglePlayerFullscreen(
  frame: FullscreenFrameLike,
  video: HTMLVideoElement | FullscreenVideoLike | null | undefined,
  doc: FullscreenDocumentLike = document,
): Promise<FullscreenResult> {
  if (currentFullscreenElement(doc) !== null) {
    if (doc.exitFullscreen) {
      await doc.exitFullscreen();
      return "exit";
    }
    if (doc.webkitExitFullscreen) {
      doc.webkitExitFullscreen();
      return "exit";
    }
    return "unavailable";
  }

  if (frame.requestFullscreen) {
    await frame.requestFullscreen();
    return "frame";
  }
  if (frame.webkitRequestFullscreen) {
    frame.webkitRequestFullscreen();
    return "frame";
  }

  const nativeVideo = video as FullscreenVideoLike | null | undefined;
  if (
    nativeVideo?.webkitEnterFullscreen &&
    nativeVideo.webkitSupportsFullscreen !== false
  ) {
    nativeVideo.webkitEnterFullscreen();
    return "video";
  }

  return "unavailable";
}
