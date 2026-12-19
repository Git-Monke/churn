import { describe, expect, it } from "vitest";

import {
  chooseSpatialTarget,
  directionForKey,
  isBackKey,
  moveTextCaret,
  resolveBackAction,
  routeBackHash,
  type BackContext,
  type FocusRect,
  type SpatialCandidate,
} from "@/lib/dpad-navigation";

const rect = (left: number, top: number, width = 100, height = 50): FocusRect => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});

const candidate = (id: string, x: number, y: number, width = 100, height = 50): SpatialCandidate<string> => ({
  value: id,
  rect: rect(x, y, width, height),
});

const back = (overrides: Partial<BackContext> = {}): BackContext => ({
  key: "GoBack",
  overlayOpen: false,
  editable: false,
  onLogin: false,
  loginHasBackButton: false,
  inPlayer: false,
  inPlayerControls: false,
  hash: "#/library",
  ...overrides,
});

describe("directionForKey", () => {
  it("maps arrow keys and ignores everything else", () => {
    expect(directionForKey("ArrowLeft")).toBe("left");
    expect(directionForKey("ArrowRight")).toBe("right");
    expect(directionForKey("ArrowUp")).toBe("up");
    expect(directionForKey("ArrowDown")).toBe("down");
    expect(directionForKey("Enter")).toBeUndefined();
  });
});

describe("isBackKey", () => {
  it("recognises remote and keyboard back keys", () => {
    expect(isBackKey("Escape")).toBe(true);
    expect(isBackKey("Backspace")).toBe(true);
    expect(isBackKey("GoBack")).toBe(true);
    expect(isBackKey("BrowserBack")).toBe(true);
    expect(isBackKey("Enter")).toBe(false);
  });
});

describe("moveTextCaret", () => {
  const caret = (value: string, start: number, end = start) => {
    const state = { start, end };
    return {
      state,
      target: {
        value,
        get selectionStart() {
          return state.start;
        },
        get selectionEnd() {
          return state.end;
        },
        setSelectionRange(nextStart: number, nextEnd: number) {
          state.start = nextStart;
          state.end = nextEnd;
        },
      },
    };
  };

  it("moves a collapsed caret by one character", () => {
    const { state, target } = caret("severance", 4);
    moveTextCaret(target, "left");
    expect(state).toEqual({ start: 3, end: 3 });
    moveTextCaret(target, "right");
    expect(state).toEqual({ start: 4, end: 4 });
  });

  it("clamps at both ends of the field", () => {
    const start = caret("abc", 0);
    moveTextCaret(start.target, "left");
    expect(start.state).toEqual({ start: 0, end: 0 });

    const end = caret("abc", 3);
    moveTextCaret(end.target, "right");
    expect(end.state).toEqual({ start: 3, end: 3 });
  });

  it("collapses a selection to the side it moves toward", () => {
    const left = caret("severance", 2, 6);
    moveTextCaret(left.target, "left");
    expect(left.state).toEqual({ start: 2, end: 2 });

    const right = caret("severance", 2, 6);
    moveTextCaret(right.target, "right");
    expect(right.state).toEqual({ start: 6, end: 6 });
  });
});

describe("chooseSpatialTarget", () => {
  const origin = rect(0, 0);

  it("prefers the same row over a diagonal card", () => {
    const candidates = [
      candidate("right", 120, 0),
      candidate("diagonal", 120, 60),
      candidate("below", 0, 60),
    ];
    expect(chooseSpatialTarget(origin, candidates, "right")).toBe("right");
    expect(chooseSpatialTarget(origin, candidates, "down")).toBe("below");
  });

  it("does not wrap around at the end of a row", () => {
    const candidates = [
      candidate("left", -120, 0),
      candidate("below-same-column", 0, 60),
    ];
    expect(chooseSpatialTarget(origin, candidates, "right")).toBeUndefined();
    expect(chooseSpatialTarget(origin, candidates, "left")).toBe("left");
  });

  it("skips degenerate rects and returns undefined when nothing is in direction", () => {
    const candidates = [
      candidate("zero", 120, 0, 0, 0),
      candidate("up", 0, -60),
    ];
    expect(chooseSpatialTarget(origin, candidates, "right")).toBeUndefined();
    expect(chooseSpatialTarget(origin, [], "up")).toBeUndefined();
    expect(chooseSpatialTarget(origin, candidates, "up")).toBe("up");
  });

  it("breaks equal scores by the smaller cross-axis offset", () => {
    const candidates = [
      candidate("far-row", 120, 30),
      candidate("same-row", 120, 0),
    ];
    expect(chooseSpatialTarget(origin, candidates, "right")).toBe("same-row");
  });

  it("prefers a same-row control over a closer scrubber on the row above", () => {
    const mute = rect(50, 60, 44, 44);
    const candidates = [
      candidate("scrubber", 0, 0, 460, 44),
      candidate("fullscreen", 400, 60, 44, 44),
    ];
    expect(chooseSpatialTarget(mute, candidates, "right")).toBe("fullscreen");
  });
});

describe("routeBackHash", () => {
  it("returns to the originating show for playback from a season", () => {
    expect(
      routeBackHash("#/play/ep-1?source=jellyfin&show=show-1&season=2"),
    ).toBe("#/library/show/jellyfin/show-1/season/2");
    expect(routeBackHash("#/play/movie-1")).toBe("#/library");
    expect(routeBackHash("#/library/show/sonarr/show-1")).toBe("#/library");
    expect(routeBackHash("#/search")).toBe("#/library");
    expect(routeBackHash("#/library")).toBeNull();
  });
});

describe("resolveBackAction", () => {
  it("closes the topmost overlay before changing screens", () => {
    expect(resolveBackAction(back({ overlayOpen: true, key: "Escape" }))).toEqual({ kind: "allow" });
    expect(resolveBackAction(back({ overlayOpen: true, key: "GoBack" }))).toEqual({
      kind: "close-overlay",
    });
  });

  it("keeps text editing keys native", () => {
    expect(resolveBackAction(back({ editable: true, key: "Backspace" }))).toEqual({
      kind: "allow",
    });
    expect(resolveBackAction(back({ editable: true, key: "Escape" }))).toEqual({
      kind: "allow",
    });
  });

  it("blurs text fields and player controls before leaving", () => {
    expect(resolveBackAction(back({ editable: true }))).toEqual({ kind: "blur-input" });
    expect(resolveBackAction(back({ inPlayer: true, inPlayerControls: true }))).toEqual({
      kind: "blur-player-control",
    });
    expect(
      resolveBackAction(
        back({
          inPlayer: true,
          inPlayerControls: false,
          hash: "#/play/ep-1?source=jellyfin&show=show-1&season=2",
        }),
      ),
    ).toEqual({
      kind: "navigate",
      hash: "#/library/show/jellyfin/show-1/season/2",
    });
  });

  it("uses the login card back button and blocks back at the root", () => {
    expect(
      resolveBackAction(back({ onLogin: true, loginHasBackButton: true })),
    ).toEqual({ kind: "login-back" });
    expect(
      resolveBackAction(back({ onLogin: true, editable: true, loginHasBackButton: true })),
    ).toEqual({ kind: "login-back" });
    expect(resolveBackAction(back({ onLogin: true }))).toEqual({ kind: "block" });
    expect(resolveBackAction(back())).toEqual({ kind: "block" });
  });

  it("navigates to the library from secondary screens", () => {
    expect(resolveBackAction(back({ hash: "#/library/movie/jellyfin/movie-1" }))).toEqual({
      kind: "navigate",
      hash: "#/library",
    });
    expect(resolveBackAction(back({ hash: "#/search" }))).toEqual({
      kind: "navigate",
      hash: "#/library",
    });
  });
});
