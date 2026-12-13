import { describe, expect, it } from "vitest";

import type { ActivityItem, LibraryItem } from "@/api/types";
import { mergeLibraryEntries } from "@/features/library/library-entries";

const library: LibraryItem = { id: "jf-9", name: "9", type: "Movie", year: 2009, tmdbId: 12244 };

function activity(status: ActivityItem["status"], progress: number): ActivityItem {
  return {
    key: "movie:12244",
    kind: "movie",
    title: "9",
    queueCount: 1,
    status,
    progress,
    downloadClients: ["qBittorrent"],
    protocols: ["torrent"],
  };
}

describe("mergeLibraryEntries", () => {
  it("drops a finished download once Jellyfin has the movie", () => {
    const [entry, ...rest] = mergeLibraryEntries([library], [], [activity("importing", 100)]);
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ key: "movie:12244", status: "available" });
    expect(entry?.activity).toBeUndefined();
  });

  it("keeps a finished download until Jellyfin has the movie", () => {
    const [entry] = mergeLibraryEntries([], [], [activity("importing", 100)]);
    expect(entry?.activity?.status).toBe("importing");
  });

  it("keeps a running download of another version of a library movie", () => {
    const [entry] = mergeLibraryEntries([library], [], [activity("downloading", 40)]);
    expect(entry).toMatchObject({ status: "both", activity: { progress: 40 } });
  });
});
