import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { OnTheWay } from "@/features/library/OnTheWay";
import type { LibraryEntry } from "@/features/library/library-entries";

const base: LibraryEntry = {
  key: "movie:1170608",
  type: "Movie",
  requested: {
    key: "movie:1170608",
    service: "radarr",
    kind: "movie",
    arrId: 52,
    title: "Dune: Part Three",
    year: 2026,
    tmdbId: 1170608,
    available: true,
  },
  status: "scanning",
};

function render(entries: LibraryEntry[]): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <OnTheWay entries={entries} />
    </QueryClientProvider>,
  );
}

describe("OnTheWay status labels", () => {
  it("labels an in-progress scan as Indexing", () => {
    expect(render([base])).toContain(">Indexing<");
  });

  it("labels a timed-out scan as Scan failed rather than Indexing", () => {
    const html = render([{ ...base, status: "scan_failed" }]);
    expect(html).toContain(">Scan failed<");
    expect(html).not.toContain(">Indexing<");
  });
});
