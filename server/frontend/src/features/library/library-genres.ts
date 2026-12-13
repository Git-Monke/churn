import type { LibraryEntry } from "@/features/library/library-entries";

/** Distinct Jellyfin genres across the entries, alphabetically. */
export function libraryGenres(entries: LibraryEntry[]): string[] {
  const genres = new Set(entries.flatMap((entry) => entry.library?.genres ?? []));
  return [...genres]
    .filter((genre) => genre.trim() !== "")
    .sort((left, right) => left.localeCompare(right));
}

/** Entries tagged with any of the genres; everything when none is chosen. */
export function filterByGenres(entries: LibraryEntry[], genres: string[]): LibraryEntry[] {
  return genres.length === 0
    ? entries
    : entries.filter((entry) =>
        entry.library?.genres?.some((genre) => genres.includes(genre)),
      );
}

/**
 * A chip color derived only from the genre's name, so it is the same in every
 * session and browser. Lightness and chroma are fixed to suit both themes; only
 * the hue varies. Changing the hash recolors every genre.
 */
export function genreColor(genre: string): string {
  // FNV-1a, then a mixing step so similar names do not get neighboring hues.
  let hash = 0x811c9dc5;
  for (const character of genre.trim().toLowerCase()) {
    hash = Math.imul(hash ^ (character.codePointAt(0) ?? 0), 0x01000193);
  }
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash ^= hash >>> 13;
  return `oklch(0.65 0.15 ${(hash >>> 0) % 360})`;
}
