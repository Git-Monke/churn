import { describe, expect, it } from "vitest";

import type { LibraryEntry } from "@/features/library/library-entries";
import { filterByGenres, genreColor, libraryGenres } from "@/features/library/library-genres";

function entry(id: string, genres?: string[]): LibraryEntry {
  return {
    key: id,
    type: "Movie",
    library: { id, name: id, type: "Movie", genres },
    status: "available",
  };
}

const notIndexed: LibraryEntry = { key: "series:1", type: "Series", status: "requested" };
const entries = [
  entry("a", ["Thriller", "Drama"]),
  entry("b", ["Drama", ""]),
  entry("c"),
  entry("d", ["Comedy"]),
  notIndexed,
];

describe("library genres", () => {
  it("lists each genre once, sorted, without blanks", () => {
    expect(libraryGenres(entries)).toEqual(["Comedy", "Drama", "Thriller"]);
  });

  it("keeps titles with any of the chosen genres", () => {
    expect(filterByGenres(entries, ["Drama"]).map((item) => item.key)).toEqual(["a", "b"]);
    expect(filterByGenres(entries, ["Thriller", "Comedy"]).map((item) => item.key)).toEqual([
      "a",
      "d",
    ]);
  });

  it("keeps everything, including untagged titles, when no genre is chosen", () => {
    expect(filterByGenres(entries, [])).toEqual(entries);
  });
});

describe("genreColor", () => {
  it("pins colors to names so they never change between sessions", () => {
    expect(genreColor("Drama")).toBe("oklch(0.65 0.15 193)");
    expect(genreColor("Horror")).toBe("oklch(0.65 0.15 38)");
  });
});
