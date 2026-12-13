import { describe, expect, it } from "vitest";

import type { CatalogIndexer } from "@/api/types";

import { filterCatalog, languageName } from "./catalog-filter";

function indexer(name: string, overrides: Partial<CatalogIndexer> = {}): CatalogIndexer {
  return { definition: name, name, contentTypes: ["tv"], added: false, ...overrides };
}

const catalog = [
  indexer("General", { contentTypes: ["movies", "tv", "anime"], description: "Everything" }),
  indexer("Nyaa.si", {
    contentTypes: ["movies", "tv", "anime"],
    description: "Public site for anime and manga",
  }),
  indexer("Films", { contentTypes: ["movies"], language: "fr-FR" }),
  indexer("EZTV"),
];

const names = (query: string, filter: Parameters<typeof filterCatalog>[2] = "all") =>
  filterCatalog(catalog, query, filter).map((entry) => entry.name);

describe("filterCatalog", () => {
  it("lists everything by name without a search", () => {
    expect(names("")).toEqual(["EZTV", "Films", "General", "Nyaa.si"]);
  });

  it("puts dedicated anime sites first", () => {
    expect(names("", "anime")).toEqual(["Nyaa.si", "General"]);
    expect(names("anime")).toEqual(["Nyaa.si", "General"]);
  });

  it("needs every word, in any field", () => {
    expect(names("french")).toEqual(["Films"]);
    expect(names("MANGA public")).toEqual(["Nyaa.si"]);
    expect(names("manga french")).toEqual([]);
  });

  it("combines the search with the type", () => {
    expect(names("nyaa", "movies")).toEqual(["Nyaa.si"]);
    expect(names("eztv", "movies")).toEqual([]);
  });

  it("does not reorder the list it was given", () => {
    expect(catalog[0]?.name).toBe("General");
  });
});

describe("languageName", () => {
  it("falls back to the tag", () => {
    expect(languageName("ja-JP")).toBe("Japanese");
    expect(languageName("not a tag")).toBe("not a tag");
    expect(languageName(undefined)).toBeUndefined();
  });
});
