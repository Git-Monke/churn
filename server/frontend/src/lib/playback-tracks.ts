import type { PlaybackAudioTrack, PlaybackItem, PlaybackQuality, PlaybackSubtitle } from "@/api/types";
import type { TrackChoice, TrackPreference } from "@/lib/playback-preferences";

/** Everything that decides which stream Jellyfin produces for an item. */
export interface StreamSelection {
  quality: PlaybackQuality;
  audio?: number;
  /** Image subtitle track burned into the picture. Text tracks are overlays. */
  subtitle?: number;
}

/** The selection an item's stream was built with. */
export function streamSelection(item: PlaybackItem): StreamSelection {
  return { quality: item.quality, audio: item.audioTrack, subtitle: item.burnedSubtitle };
}

export function sameSelection(a: StreamSelection, b: StreamSelection): boolean {
  return a.quality === b.quality && a.audio === b.audio && a.subtitle === b.subtitle;
}

/** Episodes share the choice of their show. */
export function trackPreferenceKey(item: Pick<PlaybackItem, "id" | "seriesId">): string {
  return item.seriesId ?? item.id;
}

type Track = Pick<PlaybackAudioTrack, "index" | "language" | "title"> & { forced?: boolean };

/** What to remember about a track; its index means nothing in another episode. */
export function trackChoice(track: Track): TrackChoice {
  return { language: track.language, title: track.title, forced: track.forced === true };
}

/** Signs-only subtitles and commentary are often marked by name alone. */
function isPartial({ title = "", forced }: TrackChoice): boolean {
  return (
    forced === true ||
    (/\b(signs?|songs?|forced|commentary)\b/i.test(title) && !/\b(full|dialogue?s?)\b/i.test(title))
  );
}

function findTrack<T extends Track>(tracks: T[], choice: TrackChoice): T | undefined {
  const sameLanguage = tracks.filter((track) => track.language === choice.language);
  return (
    sameLanguage.find(
      (track) => track.title === choice.title && (track.forced === true) === choice.forced,
    ) ??
    (choice.language === undefined
      ? undefined
      : sameLanguage.find((track) => isPartial(trackChoice(track)) === isPartial(choice)))
  );
}

/** The item's own tracks that fit a remembered choice. */
export function matchTracks(
  item: Pick<PlaybackItem, "audioTracks" | "subtitles">,
  preference: TrackPreference,
): { audio?: PlaybackAudioTrack; subtitle?: PlaybackSubtitle } {
  return {
    audio: preference.audio ? findTrack(item.audioTracks, preference.audio) : undefined,
    subtitle:
      preference.subtitle && preference.subtitle !== "off"
        ? findTrack(item.subtitles, preference.subtitle)
        : undefined,
  };
}
