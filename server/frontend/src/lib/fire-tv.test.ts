import { describe, expect, it } from "vitest";

import { detectFireTv, parseDisplayOverride } from "@/lib/fire-tv";

const STICK_UA =
  "Mozilla/5.0 (Linux; Android 9; AFTKM) AppleWebKit/537.36 (KHTML, like Gecko) Silk/148.1.1 like Chrome/131.0 Safari/537.36";
const TABLET_UA =
  "Mozilla/5.0 (Linux; Android 11; KFTRWI) AppleWebKit/537.36 (KHTML, like Gecko) Silk/125.2.1 like Chrome/125.0 Safari/537.36";
const DESKTOP_SILK_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Silk/120.4.1 like Chrome/120.0 Safari/537.36";

describe("detectFireTv", () => {
  it("detects a Fire TV Stick from its AFT model token", () => {
    expect(
      detectFireTv({
        userAgent: STICK_UA,
        width: 1920,
        height: 1080,
        maxTouchPoints: 0,
      }),
    ).toBe(true);
  });

  it("does not treat a Fire tablet with a KF model as a TV layout", () => {
    expect(
      detectFireTv({
        userAgent: TABLET_UA,
        width: 960,
        height: 540,
        maxTouchPoints: 5,
      }),
    ).toBe(false);
  });

  it("does not match Silk on a desktop viewport without an AFT model", () => {
    expect(
      detectFireTv({
        userAgent: DESKTOP_SILK_UA,
        width: 1920,
        height: 1080,
        maxTouchPoints: 0,
      }),
    ).toBe(false);
  });

  it("honours forced display query flags", () => {
    expect(
      detectFireTv({
        userAgent: DESKTOP_SILK_UA,
        width: 1920,
        height: 1080,
        search: "?display=fire",
      }),
    ).toBe(true);
    expect(
      detectFireTv({
        userAgent: STICK_UA,
        width: 960,
        height: 540,
        search: "?display=web",
      }),
    ).toBe(false);
  });

  it("uses a remembered display choice unless the query overrides it", () => {
    expect(
      detectFireTv({
        userAgent: DESKTOP_SILK_UA,
        width: 1920,
        height: 1080,
        storedDisplay: "fire",
      }),
    ).toBe(true);
    expect(
      detectFireTv({
        userAgent: STICK_UA,
        width: 960,
        height: 540,
        storedDisplay: "fire",
        search: "?display=web",
      }),
    ).toBe(false);
  });

  it("falls back to short landscape Silk without a KF model or touch", () => {
    expect(
      detectFireTv({
        userAgent: DESKTOP_SILK_UA,
        width: 960,
        height: 540,
        maxTouchPoints: 0,
      }),
    ).toBe(true);
  });

  it("rejects the fallback for portrait, wide, tall, touch or KF devices", () => {
    const base = {
      userAgent: DESKTOP_SILK_UA,
      width: 960,
      height: 540,
      maxTouchPoints: 0,
    };
    expect(detectFireTv({ ...base, width: 540, height: 960 })).toBe(false);
    expect(detectFireTv({ ...base, width: 1101, height: 540 })).toBe(false);
    expect(detectFireTv({ ...base, width: 960, height: 701 })).toBe(false);
    expect(detectFireTv({ ...base, maxTouchPoints: 1 })).toBe(false);
    expect(
      detectFireTv({ ...base, userAgent: TABLET_UA, maxTouchPoints: 0 }),
    ).toBe(false);
  });

  it("parses only the two known display query values", () => {
    expect(parseDisplayOverride("?display=fire")).toBe("fire");
    expect(parseDisplayOverride("?display=web")).toBe("web");
    expect(parseDisplayOverride("?display=tv")).toBeUndefined();
  });
});
