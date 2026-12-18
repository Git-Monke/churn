import { afterEach, describe, expect, it, vi } from "vitest";

import {
  directFormatsParam,
  disableDirectFormats,
  shouldUseNativeHls,
  supportedDirectFormats,
  supportedHlsCopyFormats,
} from "./playback-support";

afterEach(() => vi.unstubAllGlobals());

describe("native HLS", () => {
  it("is used only without MediaSource", () => {
    expect(shouldUseNativeHls(() => "maybe", true)).toBe(false);
    expect(shouldUseNativeHls(() => "maybe", false)).toBe(true);
    expect(shouldUseNativeHls(() => "", false)).toBe(false);
  });
});

describe("direct play formats", () => {
  it("lists only what the browser accepts", () => {
    expect(supportedDirectFormats(() => "")).toEqual([]);
    expect(
      supportedDirectFormats((type) => (type.includes("hvc1.1.") ? "probably" : "")),
    ).toEqual(["mp4-hvc1-main", "mkv-hevc-main"]);
    expect(supportedDirectFormats((type) => (type.includes("avc1") ? "maybe" : ""))).toEqual([
      "mkv-h264",
    ]);
  });

  it("lists only HLS copy formats MediaSource accepts", () => {
    expect(
      supportedHlsCopyFormats(
        (type) => type.includes("vp09.00.41") || type.includes("av01.0.08M.10"),
      ),
    ).toEqual(["hls-vp9-8", "hls-av1-10"]);
    expect(supportedHlsCopyFormats(() => false)).toEqual([]);
  });

  it("stops asking for an item that failed, once", () => {
    vi.stubGlobal("document", {
      createElement: () => ({
        canPlayType: (type: string) => (type.includes("hev1.2.") ? "probably" : ""),
      }),
    });
    vi.stubGlobal("MediaSource", {
      isTypeSupported: (type: string) => type.includes("av01.0.08M.08"),
    });
    expect(directFormatsParam("a")).toBe("mp4-hev1-main10,hls-av1-8");
    expect(disableDirectFormats("a")).toBe(true);
    expect(disableDirectFormats("a")).toBe(false);
    expect(directFormatsParam("a")).toBeUndefined();
    expect(directFormatsParam("b")).toBe("mp4-hev1-main10,hls-av1-8");
  });
});
