import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppConfig } from "../src/config.js";
import { createMediaCache } from "../src/media-cache.js";
import { PLAYBACK_RANK } from "../src/release-compat.js";
import { createReleaseSearchService } from "../src/release-search.js";
import { createReleaseBlacklistStore } from "../src/release-blacklist.js";

let root: string;

function config(): AppConfig {
  return {
    host: "127.0.0.1",
    port: 4000,
    serverDir: root,
    frontendDist: path.join(root, "frontend"),
    requestTimeoutMs: 500,
    releaseTimeoutMs: 500,
    searchTimeoutMs: 2_000,
    sessionTtlMs: 60_000,
    stateDir: path.join(root, ".churn-state"),
    cookieSecure: "auto",
    services: {
      jellyfin: { id: "jellyfin", name: "Jellyfin", url: "http://jellyfin.test:8096" },
      sonarr: {
        id: "sonarr",
        name: "Sonarr",
        url: "http://sonarr.test:8989",
        apiKey: "sonarr-key",
      },
      radarr: {
        id: "radarr",
        name: "Radarr",
        url: "http://radarr.test:7878",
        apiKey: "radarr-key",
      },
    },
    qbittorrent: { url: "http://qbittorrent.test:8080" },
    prowlarr: { url: "http://prowlarr.test:9696", apiKey: "prowlarr-key" },
    introdb: { url: "https://api.introdb.test", timeoutMs: 500 },
    vpn: { statusUrl: "http://vpn-status.test:8098", timeoutMs: 500 },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function installFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) =>
      handler(String(input), init),
    ),
  );
}

function parseResponse(title: string): Response {
  if (title.startsWith("Dune.")) {
    const resolution = title.includes("2160p") ? 2160 : 1080;
    return json({
      parsedMovieInfo: {
        movieTitles: ["Dune"],
        primaryMovieTitle: "Dune",
        year: 2021,
        quality: { quality: { resolution } },
      },
    });
  }

  const seasonMatch = title.match(/S(\d{1,3})/i);
  const seasonNumber = seasonMatch ? Number.parseInt(seasonMatch[1] ?? "", 10) : undefined;
  const episodes = [...title.matchAll(/E(\d{1,3})/gi)].map((match) =>
    Number.parseInt(match[1] ?? "", 10),
  );
  return json({
    parsedEpisodeInfo: {
      seriesTitleInfo: {
        titleWithoutYear: title.startsWith("Other.Show") ? "Other Show" : "Example Show",
      },
      seasonNumber,
      episodeNumbers: episodes,
      fullSeason: episodes.length === 0,
      isMultiSeason: /S\d{1,3}\s*-\s*(?:S)?\d{1,3}/i.test(title),
      quality: { quality: { resolution: title.includes("720p") ? 720 : 1080 } },
    },
  });
}

function cachedRelease(title: string, seeders: number, indexerId = 1) {
  return {
    guid: `guid-${indexerId}-${title}`,
    title,
    size: 1_000_000_000,
    seeders,
    leechers: 3,
    indexerId,
    indexer: indexerId === 1 ? "EZTV" : "The Pirate Bay",
    protocol: "torrent",
    publishDate: "2026-01-01T00:00:00Z",
    ageHours: 12,
    infoHash: `hash-${indexerId}-${title}`,
    downloadUrl: `https://prowlarr.test/${indexerId}/download?link=${encodeURIComponent(title)}`,
  };
}

async function waitFor(condition: () => boolean | Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await condition()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("condition was not met");
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "churn-release-search-"));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

describe("progressive Prowlarr release search", () => {
  it("streams per-indexer progress and filters unrelated names", async () => {
    let releaseFirst: (() => void) | undefined;
    const firstMayFinish = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    installFetch(async (url) => {
      if (url.endsWith("/api/v1/indexer")) {
        return json([
          { id: 1, name: "EZTV", enable: true },
          { id: 2, name: "The Pirate Bay", enable: true },
        ]);
      }
      if (url.includes("/api/v3/indexer")) {
        return json([
          { id: 11, name: "EZTV (Prowlarr)" },
          { id: 12, name: "The Pirate Bay (Prowlarr)" },
        ]);
      }
      if (url.includes("/api/v3/parse")) {
        return parseResponse(new URL(url).searchParams.get("title") ?? "");
      }
      if (url.includes("/api/v1/search") && url.includes("indexerIds=1")) {
        await firstMayFinish;
        return json([
          cachedRelease("Example.Show.S01E01.1080p", 30, 1),
          cachedRelease("Other.Show.S01E01.1080p", 100, 1),
          cachedRelease("Example.Show.S02E01.1080p", 90, 1),
        ]);
      }
      if (url.includes("/api/v1/search") && url.includes("indexerIds=2")) {
        return json([cachedRelease("Example.Show.S01.720p", 10, 2)]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const media = createMediaCache({ cacheDir: path.join(root, "media") });
    await media.putSeries({
      version: 1,
      kind: "series",
      id: 42,
      title: "Example Show",
      year: 2024,
      seasons: [1, 2],
      cachedAt: "2026-01-01T00:00:00Z",
    });
    const service = createReleaseSearchService(config(), media, {
      cacheDir: path.join(root, "prowlarr"),
    });

    const first = await service.getSeriesSeason(42, 1);
    expect(first.state).toBe("searching");
    expect(first.progress).toMatchObject({ finished: 0, total: 2 });
    expect(
      first.progress?.indexers.every((indexer) => indexer.canGrab),
    ).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 10));
    const partial = await service.getSeriesSeason(42, 1);
    expect(partial.progress?.finished).toBe(1);
    expect(partial.releaseCount).toBe(1);
    expect(partial.groups[0]?.releases[0]?.title).toBe("Example.Show.S01.720p");

    releaseFirst?.();
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const snapshot = await service.getSeriesSeason(42, 1);
      if (snapshot.state === "ready") {
        expect(snapshot.progress).toMatchObject({ finished: 2, total: 2 });
        expect(snapshot.releaseCount).toBe(2);
        const releases = snapshot.groups.flatMap((group) => group.releases);
        expect(releases.map((release) => release.title).sort()).toEqual([
          "Example.Show.S01.720p",
          "Example.Show.S01E01.1080p",
        ]);
        expect(releases.find((release) => release.title === "Example.Show.S01.720p")?.seasonPack).toBe(true);
        expect(releases.find((release) => release.title === "Example.Show.S01E01.1080p")?.seasonPack).toBe(false);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("search did not finish");
  });

  it("narrows a season search to one episode without searching again", async () => {
    let searches = 0;
    installFetch((url) => {
      if (url.endsWith("/api/v1/indexer")) {
        return json([{ id: 1, name: "EZTV", enable: true }]);
      }
      if (url.includes("/api/v3/indexer")) {
        return json([{ id: 11, name: "EZTV (Prowlarr)" }]);
      }
      if (url.includes("/api/v3/parse")) {
        return parseResponse(new URL(url).searchParams.get("title") ?? "");
      }
      if (url.includes("/api/v1/search")) {
        searches += 1;
        return json([
          cachedRelease("Example.Show.S01E01.1080p", 30, 1),
          cachedRelease("Example.Show.S01E02.1080p", 25, 1),
          cachedRelease("Example.Show.S01E02E03.1080p", 20, 1),
          cachedRelease("Example.Show.S01.720p", 10, 1),
        ]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const media = createMediaCache({ cacheDir: path.join(root, "media") });
    await media.putSeries({
      version: 1,
      kind: "series",
      id: 42,
      title: "Example Show",
      year: 2024,
      seasons: [1],
      cachedAt: "2026-01-01T00:00:00Z",
    });
    let quality: "automatic" | "saveSpace" = "automatic";
    const service = createReleaseSearchService(config(), media, {
      cacheDir: path.join(root, "prowlarr"),
      downloadQuality: () => quality,
    });

    await service.getSeriesSeason(42, 1);
    await waitFor(async () => (await service.getSeriesSeason(42, 1)).state === "ready");

    expect((await service.getSeriesSeason(42, 1)).downloadQuality).toBe("automatic");
    quality = "saveSpace";
    expect((await service.getSeriesSeason(42, 1)).downloadQuality).toBe("saveSpace");
    const episode = await service.getSeriesEpisode(42, 1, 2);
    expect(episode).toMatchObject({
      downloadQuality: "saveSpace",
      kind: "series-season",
      targetId: 42,
      seasonNumber: 1,
      episodeNumber: 2,
      state: "ready",
      releaseCount: 3,
    });
    expect(
      episode.groups
        .flatMap((group) => group.releases)
        .map((release) => release.title)
        .sort(),
    ).toEqual([
      "Example.Show.S01.720p",
      "Example.Show.S01E02.1080p",
      "Example.Show.S01E02E03.1080p",
    ]);
    expect(searches).toBe(1);

    const first = await service.getSeriesEpisode(42, 1, 1);
    expect(first.releaseCount).toBe(2);
    expect(first.progress?.indexers[0]).toMatchObject({ id: 1, count: 2 });
  });

  it("expands multi-season packs through Sonarr parse", async () => {
    installFetch((url) => {
      if (url.endsWith("/api/v1/indexer")) {
        return json([{ id: 1, name: "EZTV", enable: true }]);
      }
      if (url.includes("/api/v3/indexer")) {
        return json([{ id: 11, name: "EZTV (Prowlarr)" }]);
      }
      if (url.includes("/api/v3/parse")) {
        return parseResponse(new URL(url).searchParams.get("title") ?? "");
      }
      if (url.includes("/api/v1/search")) {
        return json([cachedRelease("Example.Show.S01-07.1080p", 25, 1)]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const media = createMediaCache({ cacheDir: path.join(root, "media") });
    await media.putSeries({
      version: 1,
      kind: "series",
      id: 42,
      title: "Example Show",
      seasons: [1, 2, 3, 4, 5, 6, 7],
      cachedAt: "2026-01-01T00:00:00Z",
    });
    const service = createReleaseSearchService(config(), media, {
      cacheDir: path.join(root, "prowlarr"),
    });
    const body = await service.getSeriesSeason(42, 5);
    for (let attempt = 0; attempt < 50 && body.state !== "ready"; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const finished = await service.getSeriesSeason(42, 5);
    const release = finished.groups.flatMap((group) => group.releases)[0];
    expect(release?.seasonLabel).toBe("Seasons 1\u20137");
    expect(release?.multiSeason).toBe(true);
  });

  it("keeps every Prowlarr indexer grabbable directly", async () => {
    installFetch((url) => {
      if (url.endsWith("/api/v1/indexer")) {
        return json([
          { id: 1, name: "YTS", enable: true },
          { id: 2, name: "Uindex", enable: true },
        ]);
      }
      if (url.includes("/api/v3/indexer")) {
        return json([{ id: 7, name: "Uindex (Prowlarr)" }]);
      }
      if (url.includes("/api/v3/parse")) {
        return parseResponse(new URL(url).searchParams.get("title") ?? "");
      }
      if (url.includes("/api/v1/search") && url.includes("indexerIds=1")) {
        return json([cachedRelease("Dune.2021.1080p", 80, 1)]);
      }
      if (url.includes("/api/v1/search") && url.includes("indexerIds=2")) {
        return json([cachedRelease("Dune.2021.2160p.WEB-DL.AV1.Opus-NTb", 20, 2)]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const media = createMediaCache({ cacheDir: path.join(root, "media") });
    await media.putMovie({
      version: 1,
      kind: "movie",
      id: 7,
      title: "Dune",
      year: 2021,
      cachedAt: "2026-01-01T00:00:00Z",
    });
    const service = createReleaseSearchService(config(), media, {
      cacheDir: path.join(root, "prowlarr"),
    });
    const body = await service.getMovie(7);
    for (let attempt = 0; attempt < 50 && body.state !== "ready"; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const finished = await service.getMovie(7);
    const releases = finished.groups.flatMap((group) => group.releases);
    expect(releases).toHaveLength(2);
    expect(releases.find((release) => release.indexer === "YTS")?.canGrab).toBe(true);
    expect(releases.find((release) => release.indexer === "Uindex")?.canGrab).toBe(true);
    expect(releases.find((release) => release.indexer === "YTS")?.downloadDetail).toBeUndefined();
    // The picker's own mapper feeds the card's conversion note.
    expect(releases.find((release) => release.indexer === "Uindex")?.playback).toEqual({
      rank: PLAYBACK_RANK.unlikely,
      codec: "AV1",
    });
  });

  it("marks a blacklisted release unavailable and explains why", async () => {
    installFetch((url) => {
      if (url.endsWith("/api/v1/indexer")) {
        return json([{ id: 1, name: "YTS", enable: true }]);
      }
      if (url.includes("/api/v3/indexer")) {
        return json([{ id: 7, name: "YTS (Prowlarr)" }]);
      }
      if (url.includes("/api/v3/parse")) {
        return parseResponse(new URL(url).searchParams.get("title") ?? "");
      }
      if (url.includes("/api/v1/search")) {
        return json([
          cachedRelease("Dune.2021.1080p", 80, 1),
          cachedRelease("Dune.2021.1080p.WEB", 10, 1),
        ]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const media = createMediaCache({ cacheDir: path.join(root, "media") });
    await media.putMovie({
      version: 1,
      kind: "movie",
      id: 7,
      title: "Dune",
      year: 2021,
      cachedAt: "2026-01-01T00:00:00Z",
    });
    const blacklist = createReleaseBlacklistStore({
      stateDir: path.join(root, ".churn-state"),
    });
    await blacklist.record({
      hash: "hash-1-Dune.2021.1080p",
      name: "Dune.2021.1080p",
      executable: "Dune.2021.1080p/setup.exe",
    });
    const service = createReleaseSearchService(config(), media, {
      cacheDir: path.join(root, "prowlarr"),
      blacklist,
    });
    await waitFor(async () => (await service.getMovie(7)).state === "ready");
    const finished = await service.getMovie(7);
    const releases = finished.groups.flatMap((group) => group.releases);
    const blocked = releases.find((release) => release.title === "Dune.2021.1080p");
    expect(blocked?.canGrab).toBe(false);
    expect(blocked?.downloadDetail).toContain("setup.exe");
    // The blocked release is listed after the available one despite more seeders.
    expect(releases.map((release) => release.title)).toEqual([
      "Dune.2021.1080p.WEB",
      "Dune.2021.1080p",
    ]);
  });

  it("persists a finished snapshot and reloads it without another search", async () => {
    let searches = 0;
    installFetch((url) => {
      if (url.endsWith("/api/v1/indexer")) {
        return json([{ id: 1, name: "EZTV", enable: true }]);
      }
      if (url.includes("/api/v3/indexer")) {
        return json([{ id: 11, name: "EZTV (Prowlarr)" }]);
      }
      if (url.includes("/api/v3/parse")) {
        return parseResponse(new URL(url).searchParams.get("title") ?? "");
      }
      if (url.includes("/api/v1/search")) {
        searches += 1;
        return json([cachedRelease("Dune.2021.1080p", 80, 1)]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const media = createMediaCache({ cacheDir: path.join(root, "media") });
    await media.putMovie({
      version: 1,
      kind: "movie",
      id: 7,
      title: "Dune",
      year: 2021,
      cachedAt: "2026-01-01T00:00:00Z",
    });
    const options = { cacheDir: path.join(root, "prowlarr") };
    const first = createReleaseSearchService(config(), media, options);
    await first.getMovie(7);
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if ((await first.getMovie(7)).state === "ready") {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(searches).toBe(1);

    const second = createReleaseSearchService(config(), media, options);
    const reloaded = await second.getMovie(7);
    expect(reloaded.state).toBe("ready");
    expect(reloaded.releaseCount).toBe(1);
    expect(searches).toBe(1);
  });

  it.each([
    { genres: ["Animation", "Anime"], expected: ["[G] Example Show - 14 [1080p]", "[G] Example Show S02 [1080p]"] },
    { genres: ["Animation"], expected: ["[G] Example Show S02 [1080p]"] },
  ])("applies the anime rules to a show with genres $genres", async ({ genres, expected }) => {
    const queries: string[] = [];
    const release = (title: string, category: number) => ({
      ...cachedRelease(title, 10),
      categories: [{ id: category }],
    });
    installFetch((url) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === "/api/v1/indexer") {
        const categories = [{ id: 5000, subCategories: [{ id: 5070 }] }];
        return json([
          { id: 1, name: "Nyaa.si", enable: true, capabilities: { categories } },
          { id: 2, name: "EZTV", enable: true, capabilities: { categories: [{ id: 5000 }] } },
        ]);
      }
      if (pathname === "/api/v3/series/5") {
        return json({ id: 5, title: "Example Show", genres, seasons: [{ seasonNumber: 1 }, { seasonNumber: 2 }] });
      }
      if (pathname === "/api/v3/episode") {
        return json(
          Array.from({ length: 24 }, (_, index) => ({
            seasonNumber: index < 12 ? 1 : 2,
            episodeNumber: (index % 12) + 1,
            absoluteEpisodeNumber: index + 1,
          })),
        );
      }
      if (pathname === "/api/v3/parse") {
        const title = searchParams.get("title") ?? "";
        return title.includes("S02") ? parseResponse(title) : json({});
      }
      if (pathname === "/api/v1/search") {
        const query = searchParams.get("query") ?? "";
        queries.push(`${searchParams.get("indexerIds")} ${query} ${searchParams.get("categories")}`);
        if (searchParams.get("indexerIds") === "2") {
          return json([]);
        }
        return json([
          release("[G] Example Show S02 [1080p]", 5070),
          ...(query.endsWith("S02")
            ? []
            : [
                release("[G] Example Show - 14 [1080p]", 5070),
                // Not filed as anime, so it gets the usual strict rules.
                release("[G] Example Show - 15 [1080p]", 5000),
              ]),
        ]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    // Cached before churn kept the genre, with a search that found nothing.
    const media = createMediaCache({ cacheDir: path.join(root, "media") });
    await media.putSeries({
      version: 1,
      kind: "series",
      id: 5,
      title: "Example Show",
      seasons: [1, 2],
      cachedAt: "2026-01-01T00:00:00Z",
    });
    const cacheDir = path.join(root, "prowlarr");
    await mkdir(path.join(cacheDir, "series-5"), { recursive: true });
    await writeFile(
      path.join(cacheDir, "series-5", "s2.json"),
      JSON.stringify({
        version: 2,
        kind: "series",
        seriesId: 5,
        seasonNumber: 2,
        fetchedAt: "2026-01-01T00:00:00Z",
        indexers: [{ id: 1, name: "Nyaa.si", state: "finished", count: 0 }],
        releases: [],
      }),
    );

    const service = createReleaseSearchService(config(), media, { cacheDir });
    const titles = async () =>
      (await service.getSeriesSeason(5, 2)).groups
        .flatMap((group) => group.releases.map((entry) => entry.title))
        .sort();
    if (!genres.includes("Anime")) {
      // Other shows keep their cached search and their single query.
      expect(await titles()).toEqual([]);
      expect(queries).toEqual([]);
      await service.refreshSeriesSeason(5, 2);
    }
    await waitFor(async () => (await service.getSeriesSeason(5, 2)).state === "ready");
    expect(await titles()).toEqual(expected);
    expect(queries.sort()).toEqual([
      ...(genres.includes("Anime") ? ["1 Example Show 5070"] : []),
      "1 Example Show S02 5000",
      "2 Example Show S02 5000",
    ]);
    const episode = await service.getSeriesEpisode(5, 2, 2);
    expect(episode.groups.flatMap((group) => group.releases).map((entry) => entry.title).sort()).toEqual(expected);
  });

  it("searches again, once, after the indexers change", async () => {
    let indexers = [
      { id: 1, name: "EZTV", enable: true },
      { id: 2, name: "The Pirate Bay", enable: true },
    ];
    let down = false;
    const searched: string[] = [];
    let hold: Promise<void> | undefined;
    installFetch(async (url) => {
      if (url.endsWith("/api/v1/indexer")) {
        return down ? json({}, 500) : json(indexers);
      }
      if (url.includes("/api/v3/parse")) {
        return parseResponse(new URL(url).searchParams.get("title") ?? "");
      }
      if (url.includes("/api/v1/search")) {
        const id = new URL(url).searchParams.get("indexerIds") as string;
        searched.push(id);
        await hold;
        return json([cachedRelease(`Dune.2021.1080p.${id}`, 80, Number(id))]);
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const media = createMediaCache({ cacheDir: path.join(root, "media") });
    await media.putMovie({
      version: 1,
      kind: "movie",
      id: 7,
      title: "Dune",
      year: 2021,
      cachedAt: "2026-01-01T00:00:00Z",
    });
    const options = { cacheDir: path.join(root, "prowlarr") };
    const titles = (response: { groups: { releases: { title: string }[] }[] }) =>
      response.groups.flatMap((group) => group.releases.map((release) => release.title)).sort();

    const first = createReleaseSearchService(config(), media, options);
    await waitFor(async () => (await first.getMovie(7)).state === "ready");
    const before = await first.getMovie(7);
    const removed = before.groups
      .flatMap((group) => group.releases)
      .find((release) => release.title.endsWith(".2"));
    expect(searched).toEqual(["1", "2"]);

    // The Pirate Bay goes, Nyaa arrives, and churn restarts before anyone looks.
    await new Promise((resolve) => setTimeout(resolve, 5));
    indexers = [
      { id: 1, name: "EZTV", enable: true },
      { id: 3, name: "Nyaa.si", enable: true },
    ];
    await first.markIndexersChanged();
    const second = createReleaseSearchService(config(), media, options);

    // Prowlarr being down must not replace results that were already there.
    down = true;
    expect((await second.getMovie(7)).state).toBe("ready");
    down = false;

    let release: () => void = () => {};
    hold = new Promise((resolve) => {
      release = resolve;
    });
    const during = await second.getMovie(7);
    expect(during.state).toBe("searching");
    expect(titles(during)).toEqual(["Dune.2021.1080p.1"]);
    // Someone with the old picker open can still grab what it showed them.
    expect(await second.findRelease({ kind: "movie", movieId: 7 }, removed?.id ?? "")).toBeDefined();

    release();
    await waitFor(async () => (await second.getMovie(7)).state === "ready");
    expect(titles(await second.getMovie(7))).toEqual(["Dune.2021.1080p.1", "Dune.2021.1080p.3"]);
    expect(searched).toEqual(["1", "2", "1", "3"]);
  });

  it("persists direct download sources and discards older snapshots", async () => {
    let searches = 0;
    installFetch((url) => {
      if (url.endsWith("/api/v1/indexer")) {
        return json([{ id: 1, name: "EZTV", enable: true }]);
      }
      if (url.includes("/api/v3/indexer")) {
        return json([{ id: 11, name: "EZTV (Prowlarr)" }]);
      }
      if (url.includes("/api/v3/parse")) {
        return parseResponse(new URL(url).searchParams.get("title") ?? "");
      }
      if (url.includes("/api/v1/search")) {
        searches += 1;
        return json([cachedRelease("Dune.2021.1080p", 80, 1)]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const media = createMediaCache({ cacheDir: path.join(root, "media") });
    await media.putMovie({
      version: 1,
      kind: "movie",
      id: 7,
      title: "Dune",
      year: 2021,
      cachedAt: "2026-01-01T00:00:00Z",
    });
    const cacheDir = path.join(root, "prowlarr");
    const first = createReleaseSearchService(config(), media, { cacheDir });
    await first.getMovie(7);
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if ((await first.getMovie(7)).state === "ready") {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    const body = await first.getMovie(7);
    const id = body.groups[0]?.releases[0]?.id as string;
    const found = await first.findRelease({ kind: "movie", movieId: 7 }, id);
    expect(found?.release.downloadUrl).toBe(
      "https://prowlarr.test/1/download?link=Dune.2021.1080p",
    );

    const file = path.join(cacheDir, "movie-7.json");
    const snapshot = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    snapshot.version = 1;
    await writeFile(file, JSON.stringify(snapshot), "utf8");

    const second = createReleaseSearchService(config(), media, { cacheDir });
    await second.getMovie(7);
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if ((await second.getMovie(7)).state === "ready") {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(searches).toBe(2);
  });

  it("warms series seasons one at a time in ascending order", async () => {
    const searches: string[] = [];
    const finishSearch = new Map<string, () => void>();
    installFetch((url) => {
      if (url.endsWith("/api/v1/indexer")) {
        return json([{ id: 1, name: "EZTV", enable: true }]);
      }
      if (url.includes("/api/v3/indexer")) {
        return json([{ id: 11, name: "EZTV (Prowlarr)" }]);
      }
      if (url.includes("/api/v3/parse")) {
        return parseResponse(new URL(url).searchParams.get("title") ?? "");
      }
      if (url.includes("/api/v1/search")) {
        const query = new URL(url).searchParams.get("query") ?? "";
        searches.push(query);
        return new Promise<Response>((resolve) => {
          finishSearch.set(query, () => {
            const season = query.match(/S(\d+)/)?.[1] ?? "01";
            resolve(json([cachedRelease(`Example.Show.S${season}.1080p`, 20, 1)]));
          });
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const media = createMediaCache({ cacheDir: path.join(root, "media") });
    await media.putSeries({
      version: 1,
      kind: "series",
      id: 42,
      title: "Example Show",
      seasons: [1, 2, 3],
      cachedAt: "2026-01-01T00:00:00Z",
    });
    const service = createReleaseSearchService(config(), media, {
      cacheDir: path.join(root, "prowlarr"),
    });

    const warming = service.warmSeries(42, [3, 1, 2]);
    await waitFor(() => searches.length === 1);
    expect(searches).toEqual(["Example Show S01"]);

    finishSearch.get("Example Show S01")?.();
    await waitFor(() => searches.length === 2);
    expect(searches).toEqual(["Example Show S01", "Example Show S02"]);

    finishSearch.get("Example Show S02")?.();
    await waitFor(() => searches.length === 3);
    expect(searches).toEqual([
      "Example Show S01",
      "Example Show S02",
      "Example Show S03",
    ]);

    finishSearch.get("Example Show S03")?.();
    await warming;
    expect((await service.getSeriesSeason(42, 3)).state).toBe("ready");
  });

  it("lets an explicitly requested season jump the warm queue", async () => {
    const searches: string[] = [];
    const finishSearch = new Map<string, () => void>();
    installFetch((url) => {
      if (url.endsWith("/api/v1/indexer")) {
        return json([{ id: 1, name: "EZTV", enable: true }]);
      }
      if (url.includes("/api/v3/indexer")) {
        return json([{ id: 11, name: "EZTV (Prowlarr)" }]);
      }
      if (url.includes("/api/v3/parse")) {
        return parseResponse(new URL(url).searchParams.get("title") ?? "");
      }
      if (url.includes("/api/v1/search")) {
        const query = new URL(url).searchParams.get("query") ?? "";
        searches.push(query);
        return new Promise<Response>((resolve) => {
          finishSearch.set(query, () => {
            const season = query.match(/S(\d+)/)?.[1] ?? "01";
            resolve(json([cachedRelease(`Example.Show.S${season}.1080p`, 20, 1)]));
          });
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const media = createMediaCache({ cacheDir: path.join(root, "media") });
    await media.putSeries({
      version: 1,
      kind: "series",
      id: 42,
      title: "Example Show",
      seasons: [1, 2, 3],
      cachedAt: "2026-01-01T00:00:00Z",
    });
    const service = createReleaseSearchService(config(), media, {
      cacheDir: path.join(root, "prowlarr"),
    });

    const warming = service.warmSeries(42, [1, 2, 3]);
    await waitFor(() => searches.length === 1);
    expect(searches).toEqual(["Example Show S01"]);

    await service.getSeriesSeason(42, 3);
    expect(searches).toEqual(["Example Show S01", "Example Show S03"]);

    finishSearch.get("Example Show S03")?.();
    await waitFor(async () => (await service.getSeriesSeason(42, 3)).state === "ready");

    finishSearch.get("Example Show S01")?.();
    await waitFor(() => searches.length === 3);
    expect(searches).toEqual([
      "Example Show S01",
      "Example Show S03",
      "Example Show S02",
    ]);

    finishSearch.get("Example Show S02")?.();
    await warming;
    expect(searches.filter((query) => query === "Example Show S03")).toHaveLength(1);
  });

  it("skips seasons that Sonarr already has complete", async () => {
    const searches: string[] = [];
    installFetch((url) => {
      if (url.endsWith("/api/v1/indexer")) {
        return json([{ id: 1, name: "EZTV", enable: true }]);
      }
      if (url.includes("/api/v3/indexer")) {
        return json([{ id: 11, name: "EZTV (Prowlarr)" }]);
      }
      if (url.includes("/api/v3/parse")) {
        return parseResponse(new URL(url).searchParams.get("title") ?? "");
      }
      if (url.includes("/api/v1/search")) {
        const query = new URL(url).searchParams.get("query") ?? "";
        searches.push(query);
        return json([cachedRelease("Example.Show.S02.1080p", 20, 1)]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const media = createMediaCache({ cacheDir: path.join(root, "media") });
    await media.putSeries({
      version: 1,
      kind: "series",
      id: 42,
      title: "Example Show",
      seasons: [1, 2],
      completeSeasons: [1],
      cachedAt: "2026-01-01T00:00:00Z",
    });
    const service = createReleaseSearchService(config(), media, {
      cacheDir: path.join(root, "prowlarr"),
    });

    await service.warmSeries(42, [1, 2]);
    expect(searches).toEqual(["Example Show S02"]);
  });

});
