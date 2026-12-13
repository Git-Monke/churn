import { describe, expect, it } from "vitest";

import { rankDeleteSuggestions, type OwnedTitle } from "../src/delete-suggestions.js";
import type { JellyfinItem } from "../src/upstream/jellyfin.js";

function movie(id: number, sizeBytes = 1): OwnedTitle {
  return { service: "radarr", kind: "movie", arrId: id, title: `Movie ${id}`, tmdbId: id, sizeBytes };
}

function show(id: number): OwnedTitle {
  return { service: "sonarr", kind: "series", arrId: id, title: `Show ${id}`, tvdbId: id, sizeBytes: 1 };
}

function movieItem(id: number, created: string, itemId = `m${id}`): JellyfinItem {
  return { Id: itemId, Type: "Movie", ProviderIds: { Tmdb: String(id) }, DateCreated: created };
}

function seriesItem(id: number, created: string): JellyfinItem {
  return { Id: `s${id}`, Type: "Series", ProviderIds: { Tvdb: String(id) }, DateCreated: created };
}

function episode(seriesId: number, created: string): JellyfinItem {
  return { Id: `e-${seriesId}-${created}`, Type: "Episode", SeriesId: `s${seriesId}`, DateCreated: created };
}

function watch(item: JellyfinItem, at: string): JellyfinItem {
  return { ...item, UserData: { LastPlayedDate: at } };
}

function order(titles: OwnedTitle[], catalog: JellyfinItem[], watched: JellyfinItem[] = []) {
  return rankDeleteSuggestions(titles, catalog, watched).map((item) => item.title);
}

describe("rankDeleteSuggestions", () => {
  it("ranks never-watched titles by download date among watched ones", () => {
    const items = [1, 2, 3].map((id) => movieItem(id, "2026-01-01"));
    items[1] = movieItem(2, "2026-05-01");
    expect(
      order([movie(1), movie(2), movie(3)], items, [
        watch(items[0]!, "2026-06-01"),
        watch(items[2]!, "2026-04-01"),
      ]),
    ).toEqual(["Movie 3", "Movie 2", "Movie 1"]);
  });

  it("uses the most recent watch when several people watched a title", () => {
    const items = [movieItem(1, "2026-01-01"), movieItem(2, "2026-01-01")];
    expect(
      order([movie(1), movie(2)], items, [
        watch(items[0]!, "2026-06-01"),
        watch(items[0]!, "2026-02-01"),
        watch(items[1]!, "2026-03-01"),
      ]),
    ).toEqual(["Movie 2", "Movie 1"]);
  });

  it("dates a show by its newest episode file or watch", () => {
    const old = episode(1, "2025-01-01");
    expect(
      order(
        [show(1), show(2)],
        [
          seriesItem(1, "2025-01-01"),
          old,
          episode(1, "2026-06-01"),
          seriesItem(2, "2026-06-30"),
          episode(2, "2025-03-01"),
        ],
        [watch(old, "2025-02-01")],
      ),
    ).toEqual(["Show 2", "Show 1"]);
  });

  it("merges Jellyfin items that are versions of one movie", () => {
    const second = movieItem(1, "2026-01-01", "m1-4k");
    const [result] = rankDeleteSuggestions(
      [movie(1)],
      [movieItem(1, "2026-01-01"), second],
      [watch(second, "2026-05-01")],
    );
    expect(result?.lastWatchedAt).toBe("2026-05-01T00:00:00.000Z");
  });

  it("skips titles without a Jellyfin match or any known date", () => {
    expect(order([movie(1), movie(2)], [movieItem(2, "0001-01-01T00:00:00Z")])).toEqual([]);
  });

  it("puts the larger title first on a tie", () => {
    const items = [movieItem(1, "2026-01-01"), movieItem(2, "2026-01-01")];
    expect(order([movie(1, 5), movie(2, 9)], items)).toEqual(["Movie 2", "Movie 1"]);
  });
});
