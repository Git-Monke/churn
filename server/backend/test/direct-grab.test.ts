import { afterEach, describe, expect, it, vi } from "vitest";

import type { AppConfig } from "../src/config.js";
import {
  DIRECT_MOVIE_CATEGORY,
  DIRECT_TV_CATEGORY,
  grabTorrentDirect,
  migrateDirectDownloadCategories,
  mediaDownloadTag,
  mediaOwnerTag,
  parseMediaDownloadTag,
  type GrabQuota,
} from "../src/direct-grab.js";
import { ApiError } from "../src/errors.js";
import type { AuthUser } from "../src/auth.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function config(): AppConfig {
  return {
    requestTimeoutMs: 500,
    qbittorrent: {
      url: "http://qbittorrent.test:8080",
      apiKey: "qbt-test-key",
    },
    services: {},
  } as unknown as AppConfig;
}

const release = {
  title: "Dune.2021.1080p.BluRay.x264",
  infoHash: "abc123",
  magnetUrl: "magnet:?xt=urn:btih:abc123&dn=Dune.2021.1080p.BluRay.x264",
};

describe("direct grab media tags", () => {
  it("builds and parses the movie/series media tag", () => {
    expect(mediaDownloadTag("movie", 7)).toBe("churn-movie-7");
    expect(mediaDownloadTag("series", 42)).toBe("churn-series-42");
    expect(parseMediaDownloadTag("churn-direct,churn-movie-7")).toEqual({
      kind: "movie",
      arrId: 7,
    });
    expect(parseMediaDownloadTag("churn-direct")).toBeUndefined();
    expect(parseMediaDownloadTag("churn-movie-0")).toBeUndefined();
  });

  it("tags a new direct download with its media link", async () => {
    const bodies: URLSearchParams[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/v2/torrents/info")) {
          return new Response("[]", {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.endsWith("/api/v2/torrents/add")) {
          bodies.push(new URLSearchParams(String(init?.body)));
          return new Response("Ok.", { status: 200 });
        }
        throw new Error(`unexpected URL ${url}`);
      }),
    );

    const result = await grabTorrentDirect(config(), release, {
      kind: "movie",
      arrId: 7,
      title: "Dune",
      year: 2021,
      libraryPath: "/data/media/movies/Dune (2021)",
    });

    expect(result.alreadyDownloading).toBe(false);
    expect(bodies[0]?.get("tags")).toBe("churn-direct,churn-movie-7");
    // Not "movies": Radarr watches that category and would import it again.
    expect(bodies[0]?.get("category")).toBe("churn-movies");
  });

  it("creates churn's category before adding, and adds anyway if that fails", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        calls.push(url.replace("http://qbittorrent.test:8080/api/v2/torrents/", ""));
        if (url.endsWith("/info")) {
          return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
        }
        if (url.endsWith("/createCategory")) {
          expect(new URLSearchParams(String(init?.body)).get("category")).toBe("churn-tv");
          return new Response("boom", { status: 500 });
        }
        if (url.endsWith("/add")) {
          expect(new URLSearchParams(String(init?.body)).get("category")).toBe("churn-tv");
          return new Response("Ok.", { status: 200 });
        }
        throw new Error(`unexpected URL ${url}`);
      }),
    );

    const result = await grabTorrentDirect(config(), release, {
      kind: "series",
      arrId: 3,
      title: "Show",
      seasonNumber: 1,
      libraryPath: "/data/media/tv/Show",
    });

    expect(result.savePath).toBe("/data/media/tv/Show/Season 1");
    expect(calls).toEqual(["info", "createCategory", "add"]);
  });

  it("backfills the media tag on an existing torrent", async () => {
    const tagBodies: URLSearchParams[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/v2/torrents/info")) {
          return new Response(
            JSON.stringify([
              {
                hash: "abc123",
                name: "abc123",
                tags: "churn-direct",
                state: "metaDL",
                has_metadata: false,
              },
            ]),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.endsWith("/api/v2/torrents/addTags")) {
          tagBodies.push(new URLSearchParams(String(init?.body)));
          return new Response(null, { status: 200 });
        }
        throw new Error(`unexpected URL ${url}`);
      }),
    );

    const result = await grabTorrentDirect(config(), release, {
      kind: "movie",
      arrId: 7,
      title: "Dune",
      year: 2021,
      libraryPath: "/data/media/movies/Dune (2021)",
    });

    expect(result.alreadyDownloading).toBe(true);
    expect(tagBodies[0]?.get("hashes")).toBe("abc123");
    expect(tagBodies[0]?.get("tags")).toBe("churn-movie-7");
  });

  it("tags a new direct download with the owner's tag", async () => {
    const actor: AuthUser = { id: "user-alex", name: "Alex", isAdmin: false };
    const bodies: URLSearchParams[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/v2/torrents/info")) {
          return new Response("[]", {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.endsWith("/api/v2/torrents/add")) {
          bodies.push(new URLSearchParams(String(init?.body)));
          return new Response("Ok.", { status: 200 });
        }
        throw new Error(`unexpected URL ${url}`);
      }),
    );

    await grabTorrentDirect(
      config(),
      release,
      {
        kind: "movie",
        arrId: 7,
        title: "Dune",
        year: 2021,
        libraryPath: "/data/media/movies/Dune (2021)",
      },
      { actor },
    );

    expect(bodies[0]?.get("tags")).toBe(
      `churn-direct,churn-movie-7,${mediaOwnerTag(actor.id)}`,
    );
  });

  it("does not start the download when the quota rejects it", async () => {
    const released: Array<{ actorId: string; bytes: number }> = [];
    const reserved: number[] = [];
    const quota: GrabQuota = {
      reserve: async (_actor, bytes) => {
        reserved.push(bytes);
        throw new ApiError(409, "disk_share_exceeded", "no");
      },
      release: (actorId, bytes) => {
        released.push({ actorId, bytes });
      },
    };
    let addCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/api/v2/torrents/info")) {
          return new Response("[]", {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.endsWith("/api/v2/torrents/add")) {
          addCalls += 1;
          return new Response("Ok.", { status: 200 });
        }
        throw new Error(`unexpected URL ${url}`);
      }),
    );

    await expect(
      grabTorrentDirect(
        config(),
        { ...release, size: 11 * 1024 ** 3 },
        {
          kind: "movie",
          arrId: 7,
          title: "Dune",
          year: 2021,
          libraryPath: "/data/media/movies/Dune (2021)",
        },
        { actor: { id: "user-alex", name: "Alex", isAdmin: false }, quota },
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: "disk_share_exceeded" });
    expect(reserved).toEqual([11 * 1024 ** 3]);
    expect(addCalls).toBe(0);
    expect(released).toEqual([]);
  });

  it("leaves another person's owner tag alone on an existing torrent", async () => {
    const tagBodies: URLSearchParams[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/v2/torrents/info")) {
          return new Response(
            JSON.stringify([
              {
                hash: "abc123",
                name: "abc123",
                tags: `churn-direct,churn-user-0123456789abcdef`,
                state: "metaDL",
                has_metadata: false,
              },
            ]),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.endsWith("/api/v2/torrents/addTags")) {
          tagBodies.push(new URLSearchParams(String(init?.body)));
          return new Response(null, { status: 200 });
        }
        throw new Error(`unexpected URL ${url}`);
      }),
    );

    const result = await grabTorrentDirect(
      config(),
      release,
      {
        kind: "movie",
        arrId: 7,
        title: "Dune",
        year: 2021,
        libraryPath: "/data/media/movies/Dune (2021)",
      },
      { actor: { id: "user-alex", name: "Alex", isAdmin: false } },
    );

    expect(result.alreadyDownloading).toBe(true);
    expect(tagBodies[0]?.get("tags")).toBe("churn-movie-7");
  });
});

describe("direct download category migration", () => {
  function fakeClient() {
    const calls: string[] = [];
    return {
      calls,
      ensureCategory: vi.fn(async (category: string) => {
        calls.push(`ensure ${category}`);
      }),
      setCategory: vi.fn(async (hashes: string[], category: string) => {
        calls.push(`set ${category} ${hashes.join("|")}`);
      }),
    };
  }

  it("moves only churn's own downloads off the arr categories", async () => {
    const client = fakeClient();
    const moved = await migrateDirectDownloadCategories(client, [
      { hash: "AAA", category: "tv", tags: "churn-direct,churn-series-3" },
      { hash: "bbb", category: "movies", tags: "churn-direct" },
      { hash: "ccc", category: "tv", tags: "churn-direct" },
      // Sonarr's own download: must stay where Sonarr can import it.
      { hash: "ddd", category: "tv", tags: "" },
      // Already moved, or filed somewhere else by hand.
      { hash: "eee", category: DIRECT_TV_CATEGORY, tags: "churn-direct" },
      { hash: "fff", category: "anime", tags: "churn-direct" },
      { category: "tv", tags: "churn-direct" },
    ]);

    expect(moved).toEqual(["aaa", "ccc", "bbb"]);
    expect(client.calls).toEqual([
      `ensure ${DIRECT_TV_CATEGORY}`,
      `set ${DIRECT_TV_CATEGORY} aaa|ccc`,
      `ensure ${DIRECT_MOVIE_CATEGORY}`,
      `set ${DIRECT_MOVIE_CATEGORY} bbb`,
    ]);
  });

  it("does nothing once every direct download is moved", async () => {
    const client = fakeClient();
    const moved = await migrateDirectDownloadCategories(client, [
      { hash: "eee", category: DIRECT_TV_CATEGORY, tags: "churn-direct" },
      { hash: "ddd", category: "movies", tags: "" },
    ]);

    expect(moved).toEqual([]);
    expect(client.calls).toEqual([]);
  });
});
