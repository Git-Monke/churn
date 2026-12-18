import { describe, expect, it, vi } from "vitest";

import {
  currentFullscreenElement,
  togglePlayerFullscreen,
  type FullscreenDocumentLike,
  type FullscreenFrameLike,
  type FullscreenVideoLike,
} from "@/features/player/fullscreen";

describe("player fullscreen", () => {
  it("uses the standard frame API", async () => {
    const requestFullscreen = vi.fn().mockResolvedValue(undefined);
    const frame: FullscreenFrameLike = { requestFullscreen };

    await expect(togglePlayerFullscreen(frame, null, {})).resolves.toBe("frame");
    expect(requestFullscreen).toHaveBeenCalledOnce();
  });

  it("uses the prefixed frame API when the standard one is absent", async () => {
    const webkitRequestFullscreen = vi.fn();
    const frame: FullscreenFrameLike = { webkitRequestFullscreen };

    await expect(togglePlayerFullscreen(frame, null, {})).resolves.toBe("frame");
    expect(webkitRequestFullscreen).toHaveBeenCalledOnce();
  });

  it("falls back to native video fullscreen", async () => {
    const webkitEnterFullscreen = vi.fn();
    const video: FullscreenVideoLike = { webkitEnterFullscreen };

    await expect(togglePlayerFullscreen({}, video, {})).resolves.toBe("video");
    expect(webkitEnterFullscreen).toHaveBeenCalledOnce();
  });

  it("skips native video fullscreen when the browser rejects it", async () => {
    const webkitEnterFullscreen = vi.fn();
    const video: FullscreenVideoLike = {
      webkitEnterFullscreen,
      webkitSupportsFullscreen: false,
    };

    await expect(togglePlayerFullscreen({}, video, {})).resolves.toBe("unavailable");
    expect(webkitEnterFullscreen).not.toHaveBeenCalled();
  });

  it("exits through the matching standard or prefixed API", async () => {
    const element = {} as Element;
    const exitFullscreen = vi.fn().mockResolvedValue(undefined);
    const standard: FullscreenDocumentLike = { fullscreenElement: element, exitFullscreen };

    await expect(togglePlayerFullscreen({}, null, standard)).resolves.toBe("exit");
    expect(exitFullscreen).toHaveBeenCalledOnce();

    const webkitExitFullscreen = vi.fn();
    const prefixed: FullscreenDocumentLike = {
      webkitFullscreenElement: element,
      webkitExitFullscreen,
    };

    await expect(togglePlayerFullscreen({}, null, prefixed)).resolves.toBe("exit");
    expect(webkitExitFullscreen).toHaveBeenCalledOnce();
    expect(currentFullscreenElement(prefixed)).toBe(element);
  });

  it("reports when no fullscreen API exists", async () => {
    await expect(togglePlayerFullscreen({}, null, {})).resolves.toBe("unavailable");
  });
});
