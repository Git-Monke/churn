import { describe, expect, it } from "vitest";

import { resolvePlayerShortcut } from "@/features/player/use-player-shortcuts";

const body = { tagName: "BODY" };

describe("player shortcuts", () => {
  it("maps the documented keys", () => {
    expect(resolvePlayerShortcut({ key: " ", target: body })).toBe("toggle-play");
    expect(resolvePlayerShortcut({ key: "k", target: body })).toBe("toggle-play");
    expect(resolvePlayerShortcut({ key: "K", target: body })).toBe("toggle-play");
    expect(resolvePlayerShortcut({ key: "ArrowLeft", target: body })).toBe("seek-backward");
    expect(resolvePlayerShortcut({ key: "ArrowRight", target: body })).toBe("seek-forward");
    expect(resolvePlayerShortcut({ key: "f", target: body })).toBe("fullscreen");
    expect(resolvePlayerShortcut({ key: "m", target: body })).toBe("mute");
    expect(resolvePlayerShortcut({ key: "n", target: body })).toBe("next");
    expect(resolvePlayerShortcut({ key: "q", target: body })).toBeUndefined();
  });

  it("ignores text fields and modifier chords", () => {
    expect(
      resolvePlayerShortcut({ key: " ", target: { tagName: "INPUT", type: "text" } }),
    ).toBeUndefined();
    expect(
      resolvePlayerShortcut({ key: " ", target: { tagName: "INPUT", type: "search" } }),
    ).toBeUndefined();
    expect(resolvePlayerShortcut({ key: "k", target: { tagName: "TEXTAREA" } })).toBeUndefined();
    expect(resolvePlayerShortcut({ key: "k", target: { tagName: "SELECT" } })).toBeUndefined();
    expect(
      resolvePlayerShortcut({ key: "k", target: { tagName: "DIV", isContentEditable: true } }),
    ).toBeUndefined();
    expect(resolvePlayerShortcut({ key: "k", target: body, metaKey: true })).toBeUndefined();
    expect(resolvePlayerShortcut({ key: "k", target: body, ctrlKey: true })).toBeUndefined();
    expect(resolvePlayerShortcut({ key: "k", target: body, altKey: true })).toBeUndefined();
  });

  it("ignores buttons, inputs, links and interactive roles", () => {
    for (const target of [
      { tagName: "BUTTON" },
      { tagName: "INPUT", type: "checkbox" },
      { tagName: "INPUT", type: "range" },
      { tagName: "INPUT", type: "text" },
      { tagName: "A" },
      { tagName: "DIV", role: "slider" },
      { tagName: "DIV", role: "button" },
      { tagName: "DIV", role: "menuitem" },
      { tagName: "DIV", role: "option" },
      { tagName: "DIV", getAttribute: (name: string) => (name === "role" ? "slider" : null) },
    ]) {
      expect(resolvePlayerShortcut({ key: " ", target }), JSON.stringify(target)).toBeUndefined();
      expect(resolvePlayerShortcut({ key: "ArrowLeft", target }), JSON.stringify(target)).toBeUndefined();
    }
  });

  it("resolves shortcuts while the video is focused", () => {
    expect(resolvePlayerShortcut({ key: " ", target: { tagName: "VIDEO" } })).toBe("toggle-play");
    expect(resolvePlayerShortcut({ key: "f", target: { tagName: "VIDEO" } })).toBe("fullscreen");
    expect(resolvePlayerShortcut({ key: "ArrowLeft", target: { tagName: "VIDEO" } })).toBe(
      "seek-backward",
    );
  });

  it("stands down while a menu or dialog is open", () => {
    expect(resolvePlayerShortcut({ key: " ", target: body }, true)).toBeUndefined();
    expect(resolvePlayerShortcut({ key: "n", target: body }, true)).toBeUndefined();
  });
});
