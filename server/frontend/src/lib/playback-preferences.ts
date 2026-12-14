import type { PlaybackQuality } from "@/api/types";

const QUALITY_KEY = "churn:play:quality";
const AUTOPLAY_KEY = "churn:play:autoplay";
const QUALITIES: readonly PlaybackQuality[] = ["max", "high", "medium", "low"];

function storage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export function readPlaybackQuality(): PlaybackQuality {
  try {
    const value = storage()?.getItem(QUALITY_KEY);
    return QUALITIES.find((quality) => quality === value) ?? "max";
  } catch {
    return "max";
  }
}

export function writePlaybackQuality(quality: PlaybackQuality): void {
  try {
    storage()?.setItem(QUALITY_KEY, quality);
  } catch {
    // Preferences are optional; playback still works without storage.
  }
}

export function readAutoplay(): boolean {
  try {
    return storage()?.getItem(AUTOPLAY_KEY) !== "false";
  } catch {
    return true;
  }
}

export function writeAutoplay(enabled: boolean): void {
  try {
    storage()?.setItem(AUTOPLAY_KEY, String(enabled));
  } catch {
    // Preferences are optional; autoplay still works without storage.
  }
}

const TRACKS_KEY = "churn:play:tracks";
const MAX_TRACK_PREFERENCES = 200;

/** Describes a track without its index, which differs between episodes. */
export interface TrackChoice {
  language?: string;
  title?: string;
  forced: boolean;
}

export interface TrackPreference {
  audio?: TrackChoice;
  subtitle?: TrackChoice | "off";
}

/** Saved choices, most recently changed first. */
function readTrackPreferences(): Array<[key: string, preference: TrackPreference]> {
  try {
    const value: unknown = JSON.parse(storage()?.getItem(TRACKS_KEY) ?? "[]");
    return Array.isArray(value)
      ? value.filter(
          (entry) =>
            Array.isArray(entry) &&
            typeof entry[0] === "string" &&
            typeof entry[1] === "object" &&
            entry[1] !== null,
        )
      : [];
  } catch {
    return [];
  }
}

/** Audio and subtitle choice for a show or movie. */
export function readTrackPreference(key: string): TrackPreference {
  return readTrackPreferences().find(([saved]) => saved === key)?.[1] ?? {};
}

/** Save the given parts of the choice and keep the others. */
export function writeTrackPreference(key: string, change: TrackPreference): void {
  const merged = { ...readTrackPreference(key), ...change };
  const others = readTrackPreferences().filter(([saved]) => saved !== key);
  try {
    storage()?.setItem(
      TRACKS_KEY,
      JSON.stringify([[key, merged], ...others].slice(0, MAX_TRACK_PREFERENCES)),
    );
  } catch {
    // Preferences are optional; playback still works without storage.
  }
}
