import type { CatalogIndexer, IndexerContentType } from "@/api/types";

export type CatalogFilter = "all" | IndexerContentType;

/**
 * Match every word of the search against what is shown for an indexer. Prowlarr
 * has no popularity data, so order by how well the name fits, then by name.
 */
export function filterCatalog(
  indexers: CatalogIndexer[],
  query: string,
  filter: CatalogFilter,
): CatalogIndexer[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return indexers
    .filter((indexer) => filter === "all" || indexer.contentTypes.includes(filter))
    .filter((indexer) => {
      const text = [
        indexer.name,
        indexer.description,
        languageName(indexer.language),
        indexer.language,
        ...indexer.contentTypes,
      ]
        .join(" ")
        .toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .sort(
      (left, right) =>
        rank(left, words, filter) - rank(right, words, filter) ||
        left.name.localeCompare(right.name),
    );
}

function rank(indexer: CatalogIndexer, words: string[], filter: CatalogFilter): number {
  const name = indexer.name.toLowerCase();
  if (words.length > 0 && words.every((word) => name.includes(word))) {
    return 0;
  }
  // Many general sites also have an anime section; put dedicated ones first.
  const wantsAnime = filter === "anime" || words.includes("anime");
  if (wantsAnime && /\banime\b/i.test(`${indexer.name} ${indexer.description ?? ""}`)) {
    return 1;
  }
  return 2;
}

/** "Japanese" for `ja-JP`; the tag itself when the browser does not know it. */
export function languageName(tag: string | undefined): string | undefined {
  if (!tag) {
    return undefined;
  }
  try {
    const language = tag.split("-")[0] ?? tag;
    return new Intl.DisplayNames(["en"], { type: "language" }).of(language) ?? tag;
  } catch {
    return tag;
  }
}
