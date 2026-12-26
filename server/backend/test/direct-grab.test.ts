import { afterEach, describe, expect, it, vi } from "vitest";

import type { AppConfig } from "../src/config.js";
import {
  grabTorrentDirect,
  coverageTag,
  isExecutableFilename,
  mediaDownloadTag,
  mediaOwnerTag,
  parseCoverageTag,
  parseMediaDownloadTag,
  type GrabQuota,
} from "../src/direct-grab.js";
import { ApiError } from "../src/errors.js";
import type { ReleaseBlacklist } from "../src/release-blacklist.js";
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

describe("executable file guard", () => {
  it("matches executable extensions regardless of path, case, or trailing noise", () => {
    for (const name of [
      "Avengers.Doomsday.2026.1080p.WEB.h264-GRACE.exe",
      "readme/INSTALL.EXE ",
      "scripts/setup.BAT",
      "extras/preview.scr",
      "readme/readme.mkv.exe.",
      "bin/run.sh",
      "lib/libfoo.dll",
      "payload.jar",
    ]) {
      expect(isExecutableFilename(name), name).toBe(true);
    }
  });

  it("allows ordinary media, subtitle, and metadata files", () => {
    for (const name of [
      "readme/readme.mkv",
      "Show.S01E01.2160p.WEB-DL.mkv",
      "Subs/English.srt",
      "Show.S01E01.ass",
      "movie.nfo",
      "poster.jpg",
      "sample.mp4",
      ".hidden",
      "folder.exe/video.mkv",
    ]) {
      expect(isExecutableFilename(name), name).toBe(false);
    }
  });
});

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

  it("records what a release covers unless its season folder says it", () => {
    for (const [coverage, tag] of [
      [{ seasonNumbers: [1, 2], episodeNumbers: [] }, "churn-covers-s1+2"],
      [{ seasonNumbers: [2], episodeNumbers: [5, 6] }, "churn-covers-s2-e5+6"],
    ] as const) {
      const copy = { seasonNumbers: [...coverage.seasonNumbers], episodeNumbers: [...coverage.episodeNumbers] };
      expect(coverageTag(copy)).toBe(tag);
      expect(parseCoverageTag(`churn-direct, ${tag}`)).toEqual(copy);
    }
    expect(coverageTag({ seasonNumbers: [1], episodeNumbers: [] })).toBeUndefined();
    expect(coverageTag(undefined)).toBeUndefined();
    expect(parseCoverageTag("churn-direct")).toBeUndefined();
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

  it("refuses a blacklisted release without touching qBittorrent", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const blacklist: ReleaseBlacklist = {
      find: () => ({
        infoHash: "abc123",
        title: release.title,
        executable: "setup.exe",
        blockedAt: "2026-01-01T00:00:00Z",
      }),
      record: async () => {
        throw new Error("not used");
      },
      list: () => [],
    };

    await expect(
      grabTorrentDirect(
        config(),
        release,
        {
          kind: "movie",
          arrId: 7,
          title: "Dune",
          year: 2021,
          libraryPath: "/data/media/movies/Dune (2021)",
        },
        { blacklist },
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: "release_blocked" });
    expect(fetchMock).not.toHaveBeenCalled();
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
