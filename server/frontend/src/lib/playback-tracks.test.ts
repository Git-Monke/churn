import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PlaybackAudioTrack, PlaybackSubtitle } from "@/api/types";
import { readTrackPreference, writeTrackPreference } from "@/lib/playback-preferences";
import { matchTracks, trackChoice } from "@/lib/playback-tracks";

const audio = (index: number, language?: string, title?: string): PlaybackAudioTrack => ({
  index,
  label: `Audio ${index}`,
  language,
  title,
  default: false,
});
const subtitle = (
  index: number,
  language?: string,
  title?: string,
  forced = false,
): PlaybackSubtitle => ({ index, label: `Sub ${index}`, language, title, forced, burnIn: true });

describe("matchTracks", () => {
  it("finds the same track at another index", () => {
    const choice = {
      audio: trackChoice(audio(1, "jpn", "Stereo")),
      subtitle: trackChoice(subtitle(5, "eng", "Full")),
    };
    const matched = matchTracks(
      {
        audioTracks: [audio(1, "eng"), audio(2, "jpn", "5.1"), audio(3, "jpn", "Stereo")],
        subtitles: [subtitle(4, "eng", "Signs"), subtitle(7, "eng", "Full")],
      },
      choice,
    );
    expect(matched.audio?.index).toBe(3);
    expect(matched.subtitle?.index).toBe(7);
  });

  it("falls back to the language but never swaps full subtitles for signs", () => {
    const full = { subtitle: trackChoice(subtitle(5, "eng", "Group A")) };
    const match = (subtitles: PlaybackSubtitle[], preference = full) =>
      matchTracks({ audioTracks: [], subtitles }, preference).subtitle?.index;
    expect(match([subtitle(2, "eng", "Signs & Songs"), subtitle(3, "eng", "Group B")])).toBe(3);
    expect(match([subtitle(2, "eng", undefined, true), subtitle(3, "eng")])).toBe(3);
    expect(match([subtitle(2, "eng", "Signs & Songs")])).toBeUndefined();
    expect(match([subtitle(2, "ger", "Group A")])).toBeUndefined();
  });

  it("selects nothing without a choice or when subtitles are off", () => {
    const item = { audioTracks: [audio(1, "jpn")], subtitles: [subtitle(2, "eng")] };
    expect(matchTracks(item, {})).toEqual({});
    expect(matchTracks(item, { subtitle: "off" })).toEqual({});
  });
});

describe("track preferences", () => {
  let saved: Map<string, string>;
  beforeEach(() => {
    saved = new Map();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => saved.get(key) ?? null,
        setItem: (key: string, value: string) => saved.set(key, value),
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("changes one part and keeps the other", () => {
    writeTrackPreference("show", { audio: { language: "jpn", forced: false } });
    writeTrackPreference("show", { subtitle: "off" });
    expect(readTrackPreference("show")).toEqual({
      audio: { language: "jpn", forced: false },
      subtitle: "off",
    });
    expect(readTrackPreference("other")).toEqual({});
  });

  it("keeps the 200 most recent and survives broken storage", () => {
    for (let index = 0; index <= 200; index += 1) {
      writeTrackPreference(`show-${index}`, { subtitle: "off" });
    }
    expect(readTrackPreference("show-0")).toEqual({});
    expect(readTrackPreference("show-200")).toEqual({ subtitle: "off" });
    saved.set("churn:play:tracks", "{broken");
    expect(readTrackPreference("show-200")).toEqual({});
  });
});
