import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { AppConfig } from "../src/config.js";
import { mediaOwnerTag } from "../src/direct-grab.js";
import { buildServer } from "./support/build-server.js";

let testServerCounter = 0;

function makeConfig(overrides: Partial<AppConfig["services"]> = {}): AppConfig {
  const serverDir = `/tmp/churn-test-${process.pid}-${++testServerCounter}`;
  return {
    host: "127.0.0.1",
    port: 4000,
    serverDir,
    frontendDist: "/tmp/churn-test/frontend/dist",
    requestTimeoutMs: 500,
    releaseTimeoutMs: 500,
    searchTimeoutMs: 2_000,
    sessionTtlMs: 12 * 60 * 60 * 1000,
    stateDir: path.join(serverDir, ".churn-state"),
    cookieSecure: "auto",
    services: {
      jellyfin: {
        id: "jellyfin",
        name: "Jellyfin",
        url: "http://jellyfin.test:8096",
        ...overrides.jellyfin,
      },
      sonarr: {
        id: "sonarr",
        name: "Sonarr",
        url: "http://sonarr.test:8989",
        apiKey: "sonarr-key",
        ...overrides.sonarr,
      },
      radarr: {
        id: "radarr",
        name: "Radarr",
        url: "http://radarr.test:7878",
        apiKey: "radarr-key",
        ...overrides.radarr,
      },
    },
    qbittorrent: {
      url: "http://qbittorrent.test:8080",
    },
    prowlarr: {
      url: "http://prowlarr.test:9696",
      apiKey: "prowlarr-key",
    },
    introdb: { url: "https://api.introdb.test", timeoutMs: 500 },
    vpn: {
      statusUrl: "http://vpn-status.test:8098",
      timeoutMs: 500,
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function arrParseResponse(url: string, title: string): Response {
  const resolution = title.includes("2160p")
    ? 2160
    : title.includes("1080p")
      ? 1080
      : title.includes("720p")
        ? 720
        : title.includes("480p")
          ? 480
          : undefined;
  const quality = resolution ? { quality: { resolution } } : undefined;
  if (url.includes("radarr.test") || title.startsWith("Dune.")) {
    return jsonResponse({
      parsedMovieInfo: {
        movieTitles: ["Dune"],
        primaryMovieTitle: "Dune",
        year: 2021,
        ...(quality ? { quality } : {}),
      },
    });
  }

  const seasonMatch = title.match(/S(\d{1,3})/i);
  const episodes = [...title.matchAll(/E(\d{1,3})/gi)].map((match) =>
    Number.parseInt(match[1] ?? "", 10),
  );
  const multiSeason = /S\d{1,3}\s*-\s*(?:S)?\d{1,3}/i.test(title);
  return jsonResponse({
    parsedEpisodeInfo: {
      seriesTitleInfo: {
        titleWithoutYear: title.startsWith("Other.Show") ? "Other Show" : "Example Show",
      },
      seasonNumber: seasonMatch ? Number.parseInt(seasonMatch[1] ?? "", 10) : undefined,
      episodeNumbers: episodes,
      fullSeason: episodes.length === 0,
      isMultiSeason: multiSeason,
      releaseType: episodes.length === 0 ? "seasonPack" : "singleEpisode",
      ...(quality ? { quality } : {}),
    },
  });
}

const testAuthResult = {
  AccessToken: "test-user-token",
  User: { Id: "test-user", Name: "tester", Policy: { IsAdministrator: true } },
};

function installFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/Users/AuthenticateByName")) {
      return jsonResponse(testAuthResult);
    }
    return handler(url, init);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

/** What `AbortSignal.timeout` rejects with, as `fetchWithTimeout` sees it. */
function timeoutError(): Error {
  return Object.assign(new Error("The operation was aborted due to timeout"), {
    name: "TimeoutError",
  });
}

async function login(app: Awaited<ReturnType<typeof buildServer>>): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "tester", password: "test-password" },
  });
  expect(response.statusCode).toBe(200);
  const setCookie = response.headers["set-cookie"];
  const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (!cookieHeader) {
    throw new Error("login did not set a session cookie");
  }
  const cookie = cookieHeader.split(";")[0] ?? cookieHeader;
  const fetchMock = globalThis.fetch as unknown as { mockClear?: () => void };
  fetchMock.mockClear?.();
  return cookie;
}

/** Build an app, sign in once, and attach the session cookie to every inject. */
async function buildAuthedServer(config: AppConfig): Promise<Awaited<ReturnType<typeof buildServer>>> {
  if (!vi.isMockFunction(globalThis.fetch)) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/Users/AuthenticateByName")) {
          return jsonResponse(testAuthResult);
        }
        throw new Error(`unexpected fetch ${url}`);
      }),
    );
  }
  const app = await buildServer(config);
  const cookie = await login(app);

  const originalInject = app.inject.bind(app) as unknown as (
    opts: Record<string, unknown>,
  ) => Promise<unknown>;
  app.inject = ((opts: string | Record<string, unknown>) => {
    const options: Record<string, unknown> =
      typeof opts === "string" ? { method: "GET", url: opts } : { ...opts };
    const headers = {
      ...((options.headers as Record<string, string> | undefined) ?? {}),
      cookie,
    };
    return originalInject({ ...options, headers });
  }) as unknown as typeof app.inject;

  return app;
}

function flattenCachedReleases(body: {
  groups?: Array<{ releases: Array<{ title: string }> }>;
}): Array<Record<string, unknown>> {
  return (body.groups ?? []).flatMap((group) => group.releases as Array<Record<string, unknown>>);
}

async function waitForCachedReleases(
  app: Awaited<ReturnType<typeof buildServer>>,
  url: string,
): Promise<Record<string, any>> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await app.inject({ method: "GET", url });
    const body = response.json() as Record<string, any>;
    if (body.state === "ready" || body.state === "error") {
      return body;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`release cache did not become ready for ${url}`);
}

async function waitForCachedReleasesAs(
  app: Awaited<ReturnType<typeof buildServer>>,
  cookie: string,
  url: string,
): Promise<Record<string, any>> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await app.inject({
      method: "GET",
      url,
      headers: { cookie },
    });
    const body = response.json() as Record<string, any>;
    if (body.state === "ready" || body.state === "error") {
      return body;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`release cache did not become ready for ${url}`);
}

const appConfig = makeConfig();

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("health", () => {
  it("reports backend liveness", async () => {
    const app = await buildServer(appConfig);
    const response = await app.inject({ method: "GET", url: "/api/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
    await app.close();
  });
});

function vpnAgentPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    checkedAt: "2026-01-01T12:00:00.000Z",
    durationMs: 1840,
    secure: true,
    provider: "mullvad",
    protocol: "wireguard",
    checks: {
      tunnelExit: true,
      killSwitch: true,
      dns: true,
      ipv6: true,
      firewallException: true,
    },
    exit: {
      ip: "185.65.134.10",
      country: "Netherlands",
      organization: "Mullvad VPN",
    },
    dns: { nameservers: ["127.0.0.1"] },
    firewall: { directEgressBlocked: true, exception: "192.168.1.10/32" },
    ipv6: { disabled: true },
    coverage: [
      { id: "qbittorrent", reachable: true },
      { id: "prowlarr", reachable: true },
      { id: "flaresolverr", reachable: false },
    ],
    ...overrides,
  };
}

describe("vpn", () => {
  it("requires a dashboard session", async () => {
    const app = await buildServer(appConfig);
    const response = await app.inject({ method: "GET", url: "/api/vpn" });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe("unauthenticated");
    await app.close();
  });

  it("returns the exit identity, checks and coverage", async () => {
    installFetch((url) => {
      expect(url).toBe("http://vpn-status.test:8098/status");
      return jsonResponse(vpnAgentPayload());
    });

    const app = await buildAuthedServer(appConfig);
    const response = await app.inject({ method: "GET", url: "/api/vpn" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body).toMatchObject({
      secure: true,
      provider: "mullvad",
      protocol: "wireguard",
      exit: {
        ip: "185.65.134.10",
        country: "Netherlands",
        organization: "Mullvad VPN",
      },
      dnsNameservers: ["127.0.0.1"],
      firewallException: "192.168.1.10/32",
    });
    expect(body.checks).toHaveLength(5);
    expect(body.checks.every((check: { passed: boolean }) => check.passed)).toBe(true);
    expect(body.coverage).toEqual([
      { id: "qbittorrent", name: "qBittorrent", reachable: true },
      { id: "prowlarr", name: "Prowlarr", reachable: true },
      { id: "flaresolverr", name: "FlareSolverr", reachable: false },
    ]);
    await app.close();
  });

  it("reports a leak without failing the request", async () => {
    installFetch(() =>
      jsonResponse(
        vpnAgentPayload({
          secure: false,
          checks: {
            tunnelExit: false,
            killSwitch: false,
            dns: true,
            ipv6: true,
            firewallException: true,
          },
          firewall: { directEgressBlocked: false, exception: "192.168.1.10/32" },
        }),
      ),
    );

    const app = await buildAuthedServer(appConfig);
    const response = await app.inject({ method: "GET", url: "/api/vpn" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.secure).toBe(false);
    expect(body.checks).toContainEqual(
      expect.objectContaining({ id: "kill_switch", passed: false }),
    );
    expect(body.checks).toContainEqual(
      expect.objectContaining({ id: "tunnel_exit", passed: false }),
    );
    await app.close();
  });

  it("rejects a malformed agent response", async () => {
    installFetch(() => jsonResponse({ checkedAt: "2026-01-01T12:00:00.000Z" }));

    const app = await buildAuthedServer(appConfig);
    const response = await app.inject({ method: "GET", url: "/api/vpn" });

    expect(response.statusCode).toBe(502);
    expect(response.json().error.code).toBe("invalid_response");
    await app.close();
  });

  it("returns an upstream error when the agent is unreachable", async () => {
    installFetch(() => {
      throw new Error("connection refused");
    });

    const app = await buildAuthedServer(appConfig);
    const response = await app.inject({ method: "GET", url: "/api/vpn" });

    expect(response.statusCode).toBe(502);
    expect(response.json().error.code).toBe("upstream_error");
    await app.close();
  });
});

describe("status", () => {
  it("reports ok arrs and a setup-required Jellyfin", async () => {
    installFetch((url) => {
      if (url.includes("jellyfin.test")) {
        return jsonResponse({
          Version: "10.11.11",
          StartupWizardCompleted: false,
        });
      }
      if (url.includes("sonarr.test")) {
        return jsonResponse({ appName: "Sonarr", version: "4.0.20" });
      }
      if (url.includes("radarr.test")) {
        return jsonResponse({ appName: "Radarr", version: "6.4.4" });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(appConfig);
    const response = await app.inject({ method: "GET", url: "/api/status" });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.services).toHaveLength(3);
    expect(body.services[0]).toMatchObject({
      id: "jellyfin",
      state: "unconfigured",
      version: "10.11.11",
    });
    expect(body.services[1]).toMatchObject({ id: "sonarr", state: "ok", version: "4.0.20" });
    expect(body.services[2]).toMatchObject({ id: "radarr", state: "ok", version: "6.4.4" });
    await app.close();
  });

  it("keeps the route healthy when one service is down", async () => {
    installFetch((url) => {
      if (url.includes("radarr.test")) {
        throw new Error("connection refused");
      }
      if (url.includes("jellyfin.test")) {
        return jsonResponse({ Version: "10.11.11", StartupWizardCompleted: false });
      }
      return jsonResponse({ appName: "Sonarr", version: "4.0.20" });
    });

    const app = await buildAuthedServer(appConfig);
    const response = await app.inject({ method: "GET", url: "/api/status" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.services[1].state).toBe("ok");
    expect(body.services[2].state).toBe("unreachable");
    await app.close();
  });

  it("marks an invalid arr key as unauthorized", async () => {
    installFetch((url) => {
      if (url.includes("jellyfin.test")) {
        return jsonResponse({ Version: "10.11.11", StartupWizardCompleted: false });
      }
      return jsonResponse({}, 401);
    });

    const app = await buildAuthedServer(appConfig);
    const response = await app.inject({ method: "GET", url: "/api/status" });
    const body = response.json();

    expect(body.services[1].state).toBe("unauthorized");
    expect(body.services[2].state).toBe("unauthorized");
    await app.close();
  });

  it("reports browser-facing URLs for loopback services", async () => {
    installFetch((url) => {
      if (url.includes("127.0.0.1:8096")) {
        return jsonResponse({ Version: "10.11.11", StartupWizardCompleted: false });
      }
      return jsonResponse({ appName: "Sonarr", version: "4.0.20" });
    });

    const config = makeConfig({
      jellyfin: { id: "jellyfin", name: "Jellyfin", url: "http://127.0.0.1:8096" },
      sonarr: {
        id: "sonarr",
        name: "Sonarr",
        url: "http://127.0.0.1:8989",
        apiKey: "sonarr-key",
      },
      radarr: {
        id: "radarr",
        name: "Radarr",
        url: "http://127.0.0.1:7878",
        apiKey: "radarr-key",
      },
    });
    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "GET",
      url: "/api/status",
      headers: { host: "100.90.93.111:4000" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().services.map((service: { url: string }) => service.url)).toEqual([
      "http://100.90.93.111:8096",
      "http://100.90.93.111:8989",
      "http://100.90.93.111:7878",
    ]);
    await app.close();
  });
});

describe("stats", () => {
  it("requires a dashboard session", async () => {
    const app = await buildServer(appConfig);
    const response = await app.inject({ method: "GET", url: "/api/stats" });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe("unauthenticated");
    await app.close();
  });

  it("returns all-time transfer totals and disk usage", async () => {
    installFetch((url) => {
      if (url.endsWith("/api/v2/sync/maindata")) {
        return jsonResponse({
          server_state: { alltime_dl: 300, alltime_ul: 100, free_space_on_disk: 500 },
        });
      }
      if (url.endsWith("/api/v3/diskspace")) {
        return jsonResponse([{ path: "/data", freeSpace: 600, totalSpace: 2_000 }]);
      }
      if (url.endsWith("/api/v3/rootfolder")) {
        return jsonResponse([{ path: "/data/media/tv", accessible: true }]);
      }
      if (url.endsWith("/api/v2/torrents/info")) {
        return jsonResponse([
          {
            name: "Big.Movie.2024.2160p",
            downloaded: 500,
            uploaded: 50,
            tags: "churn-movie-1",
          },
          {
            name: "Show.S01.1080p",
            downloaded: 200,
            uploaded: 400,
            tags: "churn-series-2",
          },
          {
            name: "Show.S02.1080p",
            downloaded: 50,
            uploaded: 0,
            tags: "churn-series-2",
          },
          { name: "Unknown.Release", downloaded: 100, uploaded: 0 },
        ]);
      }
      if (url.endsWith("/api/v3/series")) {
        return jsonResponse([
          { id: 2, title: "Example Show", statistics: { sizeOnDisk: 700 } },
        ]);
      }
      if (url.endsWith("/api/v3/movie")) {
        return jsonResponse([
          { id: 1, title: "Big Movie", statistics: { sizeOnDisk: 900 } },
        ]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-test-key";
    const app = await buildAuthedServer(config);
    const response = await app.inject({ method: "GET", url: "/api/stats" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(body).toMatchObject({
      qbittorrent: { totalDownloadedBytes: 300, totalUploadedBytes: 100 },
      disk: { totalBytes: 2_000, freeBytes: 600, usedBytes: 1_400, usedPercent: 70 },
      errors: [],
    });
    expect(body.topDownloads).toEqual([
      { name: "Big Movie", bytes: 500, kind: "movie" },
      { name: "Example Show", bytes: 200, kind: "series", detail: "Show.S01.1080p" },
      { name: "Unknown.Release", bytes: 100 },
      { name: "Example Show", bytes: 50, kind: "series", detail: "Show.S02.1080p" },
    ]);
    expect(body.topUploads).toEqual([
      { name: "Example Show", bytes: 400, kind: "series" },
      { name: "Big Movie", bytes: 50, kind: "movie" },
    ]);
    expect(body.topStorage).toEqual([
      { name: "Big Movie", bytes: 900, kind: "movie" },
      { name: "Example Show", bytes: 700, kind: "series" },
    ]);
    await app.close();
  });

  it("keeps the disk section when qBittorrent is unreachable", async () => {
    installFetch((url) => {
      if (url.includes("qbittorrent.test")) {
        throw new Error("connection refused");
      }
      if (url.endsWith("/api/v3/diskspace")) {
        return jsonResponse([{ path: "/data", freeSpace: 600, totalSpace: 2_000 }]);
      }
      if (url.endsWith("/api/v3/rootfolder")) {
        return jsonResponse([{ path: "/data/media/tv", accessible: true }]);
      }
      if (url.endsWith("/api/v3/series")) {
        return jsonResponse([
          { id: 2, title: "Example Show", statistics: { sizeOnDisk: 700 } },
        ]);
      }
      if (url.endsWith("/api/v3/movie")) {
        return jsonResponse([]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-test-key";
    const app = await buildAuthedServer(config);
    const response = await app.inject({ method: "GET", url: "/api/stats" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.disk).toEqual({
      totalBytes: 2_000,
      freeBytes: 600,
      usedBytes: 1_400,
      usedPercent: 70,
    });
    expect(body.qbittorrent).toBeUndefined();
    expect(body.topDownloads).toBeUndefined();
    expect(body.topUploads).toBeUndefined();
    expect(body.topStorage).toEqual([
      { name: "Example Show", bytes: 700, kind: "series" },
    ]);
    expect(body.errors).toEqual([
      { source: "qbittorrent", message: "qbittorrent is unreachable" },
    ]);
    await app.close();
  });
});

describe("library", () => {
  it("returns setup_required when Jellyfin's wizard is incomplete", async () => {
    installFetch(() => jsonResponse({ Version: "10.11.11", StartupWizardCompleted: false }));

    const app = await buildAuthedServer(appConfig);
    const response = await app.inject({ method: "GET", url: "/api/library" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      source: "jellyfin",
      state: "setup_required",
      items: [],
      total: 0,
    });
    await app.close();
  });

  it("returns unconfigured when the wizard is complete but no key is set", async () => {
    installFetch(() => jsonResponse({ Version: "10.11.11", StartupWizardCompleted: true }));

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({ method: "GET", url: "/api/library" });

    expect(response.json().state).toBe("unconfigured");
    await app.close();
  });

  it("maps Jellyfin items and backend image URLs", async () => {
    const config = makeConfig({
      jellyfin: {
        id: "jellyfin",
        name: "Jellyfin",
        url: "http://jellyfin.test:8096",
        apiKey: "jellyfin-key",
      },
    });

    installFetch((url) => {
      if (url.endsWith("/System/Info/Public")) {
        return jsonResponse({ Version: "10.11.11", StartupWizardCompleted: true });
      }
      if (url.endsWith("/Users/test-user/Views")) {
        return jsonResponse({
          Items: [
            { Id: "movies-view", Name: "Movies", CollectionType: "movies" },
            { Id: "shows-view", Name: "Shows", CollectionType: "tvshows" },
          ],
        });
      }
      if (url.includes("/Users/test-user/Items?")) {
        expect(url).toMatch(/[?&]ParentId=(movies-view|shows-view)(&|$)/);
        return jsonResponse({
          Items: [
            {
              Id: "movie-1",
              Name: "Example Movie",
              Type: "Movie",
              ProductionYear: 2020,
              Genres: ["Drama", "Thriller"],
              DateCreated: "2026-01-02T03:04:05.0000000Z",
              ProviderIds: { Tmdb: "12345", Tvdb: "6789", Imdb: "tt12345" },
              ImageTags: { Primary: "poster-tag" },
            },
            { Id: "bad", Name: "Ignored", Type: "Audio" },
          ],
          TotalRecordCount: 2,
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({ method: "GET", url: "/api/library" });
    const body = response.json();

    expect(body.state).toBe("ok");
    expect(body.total).toBe(1);
    expect(body.items[0]).toMatchObject({
      id: "movie-1",
      name: "Example Movie",
      type: "Movie",
      year: 2020,
      tmdbId: 12345,
      tvdbId: 6789,
      genres: ["Drama", "Thriller"],
      addedAt: "2026-01-02T03:04:05.000Z",
      imdbId: "tt12345",
      imageUrl: "/api/library/images/movie-1?tag=poster-tag",
    });
    await app.close();
  });

  it("excludes orphaned Jellyfin records that are no longer in a library view", async () => {
    const config = makeConfig({
      jellyfin: {
        id: "jellyfin",
        name: "Jellyfin",
        url: "http://jellyfin.test:8096",
        apiKey: "jellyfin-key",
      },
    });
    const requestedUrls: string[] = [];

    installFetch((url) => {
      requestedUrls.push(url);
      if (url.endsWith("/System/Info/Public")) {
        return jsonResponse({ Version: "10.11.11", StartupWizardCompleted: true });
      }
      if (url.endsWith("/Users/test-user/Views")) {
        return jsonResponse({
          Items: [{ Id: "movies-view", Name: "Movies", CollectionType: "movies" }],
        });
      }
      if (url.includes("/Users/test-user/Items?")) {
        // A phantom record from a removed /data path is not part of this view.
        return jsonResponse({
          Items: [{ Id: "real-movie", Name: "Real Movie", Type: "Movie" }],
        });
      }
      if (url.includes("/Items?Recursive=true")) {
        return jsonResponse({
          Items: [
            { Id: "real-movie", Name: "Real Movie", Type: "Movie" },
            { Id: "phantom", Name: "Downloading Episode", Type: "Movie" },
          ],
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({ method: "GET", url: "/api/library" });
    const body = response.json();

    expect(body.items.map((item: { id: string }) => item.id)).toEqual(["real-movie"]);
    expect(
      requestedUrls
        .filter((url) => url.includes("/Items?"))
        .every((url) => url.includes("ParentId=")),
    ).toBe(true);
    await app.close();
  });

  it("expires the session when Jellyfin rejects the user token", async () => {
    const config = makeConfig({
      jellyfin: {
        id: "jellyfin",
        name: "Jellyfin",
        url: "http://jellyfin.test:8096",
        apiKey: "wrong",
      },
    });

    installFetch((url) => {
      if (url.endsWith("/System/Info/Public")) {
        return jsonResponse({ Version: "10.11.11", StartupWizardCompleted: true });
      }
      return jsonResponse({}, 401);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({ method: "GET", url: "/api/library" });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe("session_expired");
    const next = await app.inject({ method: "GET", url: "/api/status" });
    expect(next.statusCode).toBe(401);
    expect(next.json().error.code).toBe("unauthenticated");
    await app.close();
  });
});

describe("continue watching", () => {
  const jellyfinConfig = makeConfig({
    jellyfin: {
      id: "jellyfin",
      name: "Jellyfin",
      url: "http://127.0.0.1:8096",
      apiKey: "jellyfin-key",
    },
  });

  it("requires a dashboard session", async () => {
    const app = await buildServer(jellyfinConfig);
    const response = await app.inject({ method: "GET", url: "/api/library/resume" });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe("unauthenticated");
    await app.close();
  });

  it("reports unconfigured without a Jellyfin API key", async () => {
    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({ method: "GET", url: "/api/library/resume" });

    expect(response.json()).toMatchObject({
      source: "jellyfin",
      state: "unconfigured",
      items: [],
    });
    await app.close();
  });

  it("maps the user's resume list with one card per series", async () => {
    let resumeRequest: RequestInit | undefined;
    let resumeUrl = "";
    let nextUpUrl = "";
    let nextUpRequest: RequestInit | undefined;
    let playedUrl = "";
    let playedRequest: RequestInit | undefined;

    installFetch((url, init) => {
      if (url.includes("/Shows/NextUp?")) {
        nextUpUrl = url;
        nextUpRequest = init;
        return jsonResponse({
          Items: [
            {
              Id: "episode-next",
              Name: "The Break Up",
              Type: "Episode",
              SeriesId: "series-2",
              SeriesName: "30 Rock",
              ParentIndexNumber: 1,
              IndexNumber: 9,
              RunTimeTicks: 12_000_000_000,
              ImageTags: { Primary: "next-still-tag" },
              UserData: {
                PlaybackPositionTicks: 0,
                Played: false,
                LastPlayedDate: "2026-11-03T00:00:00.0000000Z",
              },
            },
          ],
        });
      }
      if (url.includes("/Items?") && url.includes("Filters=IsPlayed")) {
        playedUrl = url;
        playedRequest = init;
        return jsonResponse({
          Items: [
            {
              Id: "episode-finished",
              Type: "Episode",
              SeriesId: "series-2",
              SeriesName: "30 Rock",
              ParentIndexNumber: 1,
              IndexNumber: 8,
              UserData: { Played: true, LastPlayedDate: "2026-11-05T06:00:00.0000000Z" },
            },
          ],
        });
      }
      if (url.includes("/UserItems/Resume?")) {
        resumeUrl = url;
        resumeRequest = init;
        return jsonResponse({
          Items: [
            {
              Id: "episode-new",
              Name: "Rock Show",
              Type: "Episode",
              SeriesId: "series-1",
              SeriesName: "Parks and Recreation",
              ParentIndexNumber: 1,
              IndexNumber: 6,
              RunTimeTicks: 16_096_080_000,
              ImageTags: { Primary: "still-tag" },
              UserData: {
                PlaybackPositionTicks: 2_007_299_910,
                PlayedPercentage: 12.47,
                Played: false,
                LastPlayedDate: "2026-11-05T02:38:38.8752016Z",
              },
            },
            {
              Id: "episode-old",
              Name: "Telethon",
              Type: "Episode",
              SeriesId: "series-1",
              SeriesName: "Parks and Recreation",
              ParentIndexNumber: 1,
              IndexNumber: 5,
              RunTimeTicks: 16_096_080_000,
              UserData: { PlaybackPositionTicks: 1_000_000_000, Played: false },
            },
            {
              Id: "episode-finished",
              Name: "Bailout",
              Type: "Episode",
              SeriesId: "series-2",
              SeriesName: "30 Rock",
              ParentIndexNumber: 1,
              IndexNumber: 8,
              UserData: { PlaybackPositionTicks: 300_000_000, Played: true },
            },
            {
              Id: "movie-1",
              Name: "Deep Impact",
              Type: "Movie",
              RunTimeTicks: 72_000_000_000,
              ImageTags: { Primary: "poster-tag" },
              BackdropImageTags: ["backdrop-tag"],
              UserData: {
                PlaybackPositionTicks: 18_000_000_000,
                Played: false,
                LastPlayedDate: "2026-11-04T20:00:00.0000000Z",
              },
            },
          ],
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(jellyfinConfig);
    const response = await app.inject({ method: "GET", url: "/api/library/resume" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(body.state).toBe("ok");
    expect(body.source).toBe("jellyfin");
    // Played items and the older episode of the same series are gone; the
    // remaining episode carries its still and the movie its backdrop.
    expect(body.items).toEqual([
      {
        id: "episode-new",
        kind: "episode",
        title: "Parks and Recreation",
        episodeTitle: "Rock Show",
        seriesId: "series-1",
        seasonNumber: 1,
        episodeNumber: 6,
        runtimeTicks: 16_096_080_000,
        positionTicks: 2_007_299_910,
        playedPercentage: 12.5,
        imageUrl: "/api/library/images/episode-new?tag=still-tag&maxWidth=680",
        lastPlayedDate: "2026-11-05T02:38:38.8752016Z",
      },
      {
        id: "movie-1",
        kind: "movie",
        title: "Deep Impact",
        runtimeTicks: 72_000_000_000,
        positionTicks: 18_000_000_000,
        playedPercentage: 25,
        imageUrl:
          "/api/library/images/movie-1?type=Backdrop&tag=backdrop-tag&maxWidth=680",
        lastPlayedDate: "2026-11-04T20:00:00.0000000Z",
      },
      // 30 Rock has a completed episode and nothing in progress, so it gets
      // the episode after the last completed one, dated before the movie.
      {
        id: "episode-next",
        kind: "episode",
        title: "30 Rock",
        episodeTitle: "The Break Up",
        seriesId: "series-2",
        seasonNumber: 1,
        episodeNumber: 9,
        runtimeTicks: 12_000_000_000,
        positionTicks: 0,
        playedPercentage: 0,
        upNext: true,
        imageUrl: "/api/library/images/episode-next?tag=next-still-tag&maxWidth=680",
        lastPlayedDate: "2026-11-03T00:00:00.0000000Z",
      },
    ]);

    // The route must ask for the signed-in user's own list.
    const params = new URL(resumeUrl).searchParams;
    expect(params.get("userId")).toBe("test-user");
    expect(params.get("MediaTypes")).toBe("Video");
    expect(params.get("Limit")).toBe("20");
    expect((resumeRequest?.headers as Record<string, string>)["X-Emby-Token"]).toBe(
      "test-user-token",
    );

    const nextUpParams = new URL(nextUpUrl).searchParams;
    expect(nextUpParams.get("userId")).toBe("test-user");
    expect(nextUpParams.get("Limit")).toBe("20");
    expect(nextUpParams.get("Fields")).toContain("SeriesPrimaryImageTag");
    expect((nextUpRequest?.headers as Record<string, string>)["X-Emby-Token"]).toBe(
      "test-user-token",
    );

    // The gate reads the user's finished episodes, newest first.
    const playedParams = new URL(playedUrl).searchParams;
    expect(playedParams.get("userId")).toBe("test-user");
    expect(playedParams.get("IncludeItemTypes")).toBe("Episode");
    expect(playedParams.get("Filters")).toBe("IsPlayed");
    expect(playedParams.get("SortOrder")).toBe("Descending");
    expect(playedParams.get("Limit")).toBe("80");
    expect((playedRequest?.headers as Record<string, string>)["X-Emby-Token"]).toBe(
      "test-user-token",
    );
    await app.close();
  });

  it("keeps the resume row when Next Up fails", async () => {
    installFetch((url) => {
      if (url.includes("/Shows/NextUp?")) {
        return jsonResponse({}, 500);
      }
      if (url.includes("/Items?") && url.includes("Filters=IsPlayed")) {
        return jsonResponse({ Items: [] });
      }
      return jsonResponse({
        Items: [
          {
            Id: "episode-1",
            Name: "Rock Show",
            Type: "Episode",
            SeriesId: "series-1",
            SeriesName: "Parks and Recreation",
            ParentIndexNumber: 1,
            IndexNumber: 6,
            RunTimeTicks: 4_000_000_000,
            UserData: { PlaybackPositionTicks: 500_000_000, Played: false },
          },
        ],
      });
    });

    const app = await buildAuthedServer(jellyfinConfig);
    const response = await app.inject({ method: "GET", url: "/api/library/resume" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.state).toBe("ok");
    expect(body.items).toEqual([
      {
        id: "episode-1",
        kind: "episode",
        title: "Parks and Recreation",
        episodeTitle: "Rock Show",
        seriesId: "series-1",
        seasonNumber: 1,
        episodeNumber: 6,
        runtimeTicks: 4_000_000_000,
        positionTicks: 500_000_000,
        playedPercentage: 12.5,
      },
    ]);
    await app.close();
  });

  it("does not offer an up-next card for a series with no completed episode", async () => {
    installFetch((url) => {
      if (url.includes("/Shows/NextUp?")) {
        return jsonResponse({
          Items: [
            {
              Id: "episode-first",
              Name: "Pilot",
              Type: "Episode",
              SeriesId: "series-3",
              SeriesName: "Never Watched",
              ParentIndexNumber: 1,
              IndexNumber: 1,
              UserData: { PlaybackPositionTicks: 0, Played: false },
            },
          ],
        });
      }
      return jsonResponse({ Items: [] });
    });

    const app = await buildAuthedServer(jellyfinConfig);
    const response = await app.inject({ method: "GET", url: "/api/library/resume" });

    expect(response.statusCode).toBe(200);
    expect(response.json().items).toEqual([]);
    await app.close();
  });

  it("reports an unreachable Jellyfin without failing the request", async () => {
    installFetch(() => jsonResponse({}, 500));

    const app = await buildAuthedServer(jellyfinConfig);
    const response = await app.inject({ method: "GET", url: "/api/library/resume" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.state).toBe("unreachable");
    expect(body.items).toEqual([]);
    expect(typeof body.detail).toBe("string");
    await app.close();
  });

  it("expires the session when Jellyfin rejects the user token", async () => {
    installFetch(() => jsonResponse({}, 401));

    const app = await buildAuthedServer(jellyfinConfig);
    const response = await app.inject({ method: "GET", url: "/api/library/resume" });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe("session_expired");
    await app.close();
  });
});

describe("requested library", () => {
  it("returns titles tracked by Sonarr and Radarr without requiring Jellyfin", async () => {
    installFetch((url) => {
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series")) {
        return jsonResponse([
          {
            id: 42,
            title: "Example Show",
            year: 2024,
            tvdbId: 1234,
            tmdbId: 4321,
            network: "Example TV",
            statistics: {
              episodeFileCount: 10,
              totalEpisodeCount: 10,
              percentOfEpisodes: 100,
            },
            images: [
              {
                coverType: "poster",
                remoteUrl: "https://image.tmdb.org/t/p/original/show.jpg",
              },
            ],
          },
        ]);
      }
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie")) {
        return jsonResponse([
          {
            id: 7,
            title: "Example Movie",
            year: 2020,
            tmdbId: 5678,
            hasFile: true,
            images: [
              {
                coverType: "poster",
                remoteUrl: "https://image.tmdb.org/t/p/original/movie.jpg",
              },
            ],
          },
        ]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(appConfig);
    const response = await app.inject({ method: "GET", url: "/api/library/requested" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.total).toBe(2);
    expect(body.services).toEqual([
      { id: "sonarr", state: "ok", count: 1 },
      { id: "radarr", state: "ok", count: 1 },
    ]);
    expect(body.items[0]).toMatchObject({
      key: "series:1234",
      service: "sonarr",
      kind: "series",
      arrId: 42,
      title: "Example Show",
      year: 2024,
      tvdbId: 1234,
      tmdbId: 4321,
      available: true,
      imageUrl:
        "/api/search/images/sonarr?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Foriginal%2Fshow.jpg",
    });
    expect(body.items[1]).toMatchObject({
      key: "movie:5678",
      service: "radarr",
      kind: "movie",
      arrId: 7,
      title: "Example Movie",
      year: 2020,
      tmdbId: 5678,
      available: true,
      imageUrl:
        "/api/search/images/radarr?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Foriginal%2Fmovie.jpg",
    });
    await app.close();
  });

  it("keeps the reachable arr when the other one is unavailable", async () => {
    installFetch((url) => {
      if (url.includes("sonarr.test")) {
        return jsonResponse({}, 401);
      }
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie")) {
        return jsonResponse([
          { id: 7, title: "Example Movie", year: 2020, tmdbId: 5678, hasFile: true },
        ]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(appConfig);
    const response = await app.inject({ method: "GET", url: "/api/library/requested" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.services[0]).toMatchObject({ id: "sonarr", state: "unauthorized" });
    expect(body.services[1]).toMatchObject({ id: "radarr", state: "ok", count: 1 });
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({ key: "movie:5678", service: "radarr" });
    await app.close();
  });

  it("caches title metadata without starting indexer searches", async () => {
    const requestedUrls: string[] = [];
    installFetch((url) => {
      requestedUrls.push(url);
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series")) {
        return jsonResponse([
          {
            id: 43,
            title: "Needed Show",
            seasons: [
              { seasonNumber: 0, monitored: false },
              { seasonNumber: 1, monitored: false },
              { seasonNumber: 2, monitored: false },
            ],
            statistics: { episodeFileCount: 0, totalEpisodeCount: 2 },
          },
        ]);
      }
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie")) {
        return jsonResponse([{ id: 8, title: "Needed Movie", tmdbId: 5678 }]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({ method: "GET", url: "/api/library/requested" });
    expect(response.statusCode).toBe(200);

    expect(requestedUrls.some((url) => url.includes("/api/v3/release"))).toBe(false);
    expect(sentToProwlarr(requestedUrls)).toBe(false);
    await app.close();
  });
});


describe("remove Jellyfin title", () => {
  it("deletes a Jellyfin-only movie and its files", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    installFetch((url, init) => {
      if (url.includes("jellyfin.test") && url.includes("/Items/jellyfin-movie?")) {
        calls.push({ url, method: init?.method });
        return jsonResponse({
          Id: "jellyfin-movie",
          Name: "Jellyfin Only",
          Type: "Movie",
          ProductionYear: 2024,
          ProviderIds: {},
        });
      }
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie")) {
        calls.push({ url, method: init?.method });
        return jsonResponse([]);
      }
      if (
        url.includes("jellyfin.test") &&
        url.endsWith("/Items/jellyfin-movie") &&
        init?.method === "DELETE"
      ) {
        calls.push({ url, method: init.method });
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(
      makeConfig({
        jellyfin: {
          id: "jellyfin",
          name: "Jellyfin",
          url: "http://jellyfin.test:8096",
          apiKey: "jellyfin-key",
        },
      }),
    );
    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/jellyfin/jellyfin-movie",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: "cancelled",
      service: "jellyfin",
      kind: "movie",
      id: "jellyfin-movie",
    });
    const itemLookup = calls.find((call) => call.url.includes("/Items/jellyfin-movie?"));
    expect(itemLookup?.url).toContain("userId=test-user");
    expect(calls.find((call) => call.url.endsWith("/api/v3/movie"))?.method).not.toBe(
      "DELETE",
    );
    expect(
      calls.find((call) => call.url.endsWith("/Items/jellyfin-movie"))?.method,
    ).toBe("DELETE");
    await app.close();
  });

  it("removes torrents and attribution when Jellyfin item deletion fails", async () => {
    const config = makeConfig({
      jellyfin: {
        id: "jellyfin",
        name: "Jellyfin",
        url: "http://jellyfin.test:8096",
        apiKey: "jellyfin-key",
      },
    });
    config.qbittorrent.apiKey = "qbt-test-key";
    mkdirSync(config.stateDir, { recursive: true });
    const attributionPath = path.join(config.stateDir, "media-attribution.json");
    writeFileSync(
      attributionPath,
      JSON.stringify({
        version: 1,
        entries: [
          {
            key: "movie:tmdb:999",
            addedBy: { id: "user-1", name: "Ada" },
            addedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      }),
      "utf8",
    );
    const order: string[] = [];
    installFetch((url, init) => {
      if (url.includes("jellyfin.test") && url.includes("/Items/jellyfin-movie?")) {
        return jsonResponse({
          Id: "jellyfin-movie",
          Name: "Jellyfin Only",
          Type: "Movie",
          ProductionYear: 2024,
          ProviderIds: { Tmdb: "999" },
        });
      }
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie")) {
        return jsonResponse([]);
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([
          {
            hash: "jellyfin-only-hash",
            name: "Jellyfin.Only.2024.1080p",
            progress: 1,
            size: 1000,
            state: "stalledUP",
          },
        ]);
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/delete") {
        order.push("qbt-delete");
        return new Response(null, { status: 200 });
      }
      if (
        url.includes("jellyfin.test") &&
        url.endsWith("/Items/jellyfin-movie") &&
        init?.method === "DELETE"
      ) {
        order.push("jellyfin-delete");
        return new Response("Directory not empty", { status: 500 });
      }
      if (url.includes("jellyfin.test") && url.includes("/Library/Refresh")) {
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/jellyfin/jellyfin-movie",
    });

    expect(response.statusCode).toBe(200);
    expect(order).toEqual(["qbt-delete", "jellyfin-delete"]);
    const persisted = JSON.parse(readFileSync(attributionPath, "utf8")) as {
      entries: unknown[];
    };
    expect(persisted.entries).toEqual([]);
    await app.close();
  });


  it("deletes every duplicate Jellyfin version of a movie", async () => {
    const deleted: string[] = [];
    installFetch((url, init) => {
      if (url.includes("jellyfin.test") && url.includes("/Items/jellyfin-movie?")) {
        return jsonResponse({
          Id: "jellyfin-movie",
          Name: "Example Movie",
          Type: "Movie",
          ProductionYear: 2020,
          ProviderIds: { Tmdb: "999" },
        });
      }
      if (url.includes("jellyfin.test") && url.includes("/Items?") && url.includes("IncludeItemTypes=Movie")) {
        return jsonResponse({
          Items: [
            {
              Id: "jellyfin-movie",
              Name: "Example Movie",
              Type: "Movie",
              ProductionYear: 2020,
              ProviderIds: { Tmdb: "999" },
            },
            {
              Id: "jellyfin-copy",
              Name: "Example Movie",
              Type: "Movie",
              ProductionYear: 2020,
              ProviderIds: { Tmdb: "999" },
            },
          ],
        });
      }
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie")) {
        return jsonResponse([]);
      }
      if (
        url.includes("jellyfin.test") &&
        url.includes("/Items/") &&
        init?.method === "DELETE"
      ) {
        deleted.push(url.split("/Items/")[1] ?? "");
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(
      makeConfig({
        jellyfin: {
          id: "jellyfin",
          name: "Jellyfin",
          url: "http://jellyfin.test:8096",
          apiKey: "jellyfin-key",
        },
      }),
    );
    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/jellyfin/jellyfin-movie",
    });

    expect(response.statusCode).toBe(200);
    expect(deleted.sort()).toEqual(["jellyfin-copy", "jellyfin-movie"]);
    await app.close();
  });

  it("does not delete from Jellyfin when the arr catalog cannot be checked", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    installFetch((url, init) => {
      if (url.includes("jellyfin.test") && url.includes("/Items/jellyfin-movie?")) {
        return jsonResponse({
          Id: "jellyfin-movie",
          Name: "Jellyfin Only",
          Type: "Movie",
          ProductionYear: 2024,
          ProviderIds: {},
        });
      }
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie")) {
        return jsonResponse({ message: "Radarr unavailable" }, 500);
      }
      if (
        url.includes("jellyfin.test") &&
        url.endsWith("/Items/jellyfin-movie") &&
        init?.method === "DELETE"
      ) {
        calls.push({ url, method: init.method });
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(
      makeConfig({
        jellyfin: {
          id: "jellyfin",
          name: "Jellyfin",
          url: "http://jellyfin.test:8096",
          apiKey: "jellyfin-key",
        },
      }),
    );
    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/jellyfin/jellyfin-movie",
    });

    expect(response.statusCode).toBe(502);
    expect(calls).toEqual([]);
    await app.close();
  });

  it("uses the arr delete when a Jellyfin item matches by title and year", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    installFetch((url, init) => {
      if (url.includes("jellyfin.test") && url.includes("/Items/jellyfin-movie?")) {
        return jsonResponse({
          Id: "jellyfin-movie",
          Name: "Example Movie",
          Type: "Movie",
          ProductionYear: 2020,
          ProviderIds: {},
        });
      }
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie")) {
        return jsonResponse([
          {
            id: 7,
            title: "Example Movie",
            year: 2020,
            tmdbId: 999,
            hasFile: true,
            sizeOnDisk: 1000,
          },
        ]);
      }
      if (url.includes("radarr.test") && url.includes("/api/v3/queue?")) {
        return jsonResponse({ records: [] });
      }
      if (url.includes("radarr.test") && url.includes("/api/v3/movie/7")) {
        calls.push({ url, method: init?.method });
        return new Response(null, { status: 200 });
      }
      if (url.includes("jellyfin.test") && url.includes("/Library/Refresh")) {
        calls.push({ url, method: init?.method });
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(
      makeConfig({
        jellyfin: {
          id: "jellyfin",
          name: "Jellyfin",
          url: "http://jellyfin.test:8096",
          apiKey: "jellyfin-key",
        },
      }),
    );
    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/jellyfin/jellyfin-movie",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: "cancelled",
      service: "radarr",
      kind: "movie",
      id: 7,
    });
    const movieDelete = calls.find(
      (call) => call.url.includes("/api/v3/movie/7") && call.method === "DELETE",
    );
    expect(movieDelete?.url).toContain("deleteFiles=true");
    expect(
      calls.some(
        (call) =>
          call.url.endsWith("/Items/jellyfin-movie") && call.method === "DELETE",
      ),
    ).toBe(false);
    await app.close();
  });
});

describe("cancel requested title", () => {
  it("removes matching queue records, deletes the movie, and refreshes Jellyfin", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    installFetch((url, init) => {
      if (url.includes("radarr.test") && url.includes("/api/v3/queue?")) {
        return jsonResponse({
          records: [
            {
              id: 11,
              movieId: 7,
              title: "Kung Fu Panda 2",
              status: "downloading",
              trackedDownloadState: "downloading",
            },
            { id: 12, movieId: 8, title: "Other movie" },
          ],
        });
      }
      if (url.includes("radarr.test") && url.includes("/api/v3/queue/11")) {
        calls.push({ url, method: init?.method });
        return new Response(null, { status: 200 });
      }
      if (url.includes("radarr.test") && url.includes("/api/v3/movie/7")) {
        calls.push({ url, method: init?.method });
        return new Response(null, { status: 200 });
      }
      if (url.includes("jellyfin.test") && url.includes("/Library/Refresh")) {
        calls.push({ url, method: init?.method });
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(
      makeConfig({
        jellyfin: {
          id: "jellyfin",
          name: "Jellyfin",
          url: "http://jellyfin.test:8096",
          apiKey: "jellyfin-key",
        },
      }),
    );
    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/requested/radarr/7",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: "cancelled",
      service: "radarr",
      kind: "movie",
      id: 7,
      queueRemoved: 1,
    });
    const queueDelete = calls.find((call) => call.url.includes("/api/v3/queue/11"));
    expect(queueDelete?.method).toBe("DELETE");
    expect(queueDelete?.url).toContain("removeFromClient=true");
    expect(queueDelete?.url).toContain("skipRedownload=true");
    expect(calls.some((call) => call.url.includes("/api/v3/queue/12"))).toBe(false);
    const movieDelete = calls.find(
      (call) => call.url.includes("/api/v3/movie/7") && call.method === "DELETE",
    );
    expect(movieDelete?.url).toContain("deleteFiles=true");
    expect(
      calls.some(
        (call) => call.url.includes("/Library/Refresh") && call.method === "POST",
      ),
    ).toBe(true);
    await app.close();
  });

  it("removes Jellyfin copies before deleting the arr movie files", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    installFetch((url, init) => {
      if (url.includes("radarr.test") && url.includes("/api/v3/queue?")) {
        return jsonResponse({ records: [] });
      }
      if (url.includes("radarr.test") && url.includes("/api/v3/movie/7")) {
        calls.push({ url, method: init?.method });
        if (init?.method === "DELETE") {
          return new Response(null, { status: 200 });
        }
        return jsonResponse({
          id: 7,
          title: "Dune",
          year: 2021,
          tmdbId: 438631,
        });
      }
      if (
        url.includes("jellyfin.test") &&
        url.includes("/Items?") &&
        url.includes("IncludeItemTypes=Movie")
      ) {
        return jsonResponse({
          Items: [
            {
              Id: "jf-main",
              Name: "Dune",
              Type: "Movie",
              ProductionYear: 2021,
              ProviderIds: { Tmdb: "438631" },
            },
            {
              Id: "jf-dup",
              Name: "Dune",
              Type: "Movie",
              ProductionYear: 2021,
              ProviderIds: { Tmdb: "438631" },
            },
          ],
        });
      }
      if (
        url.includes("jellyfin.test") &&
        url.includes("/Items/jf-") &&
        init?.method === "DELETE"
      ) {
        calls.push({ url, method: init.method });
        return new Response(null, { status: 204 });
      }
      if (url.includes("jellyfin.test") && url.includes("/Library/Refresh")) {
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(
      makeConfig({
        jellyfin: {
          id: "jellyfin",
          name: "Jellyfin",
          url: "http://jellyfin.test:8096",
          apiKey: "jellyfin-key",
        },
      }),
    );
    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/requested/radarr/7",
    });

    expect(response.statusCode).toBe(200);
    const jellyfinDeletes = calls.filter(
      (call) => call.url.includes("/Items/jf-") && call.method === "DELETE",
    );
    expect(
      jellyfinDeletes.map((call) => call.url.split("/Items/")[1]).sort(),
    ).toEqual(["jf-dup", "jf-main"]);
    const movieDelete = calls.find(
      (call) => call.url.includes("/api/v3/movie/7") && call.method === "DELETE",
    );
    expect(movieDelete).toBeDefined();
    for (const jellyfinDelete of jellyfinDeletes) {
      expect(calls.indexOf(jellyfinDelete)).toBeLessThan(calls.indexOf(movieDelete!));
    }
    await app.close();
  });

  it("removes the added-by tag when a title is cancelled", async () => {
    const config = makeConfig();
    mkdirSync(config.stateDir, { recursive: true });
    const attributionPath = path.join(config.stateDir, "media-attribution.json");
    writeFileSync(
      attributionPath,
      JSON.stringify({
        version: 1,
        entries: [
          {
            key: "movie:tmdb:438631",
            addedBy: { id: "user-1", name: "Ada" },
            addedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      }),
      "utf8",
    );
    installFetch((url, init) => {
      if (url.includes("radarr.test") && url.includes("/api/v3/queue?")) {
        return jsonResponse({ records: [] });
      }
      if (url.includes("radarr.test") && url.includes("/api/v3/movie/7")) {
        if (init?.method === "DELETE") {
          return new Response(null, { status: 200 });
        }
        return jsonResponse({
          id: 7,
          title: "Dune",
          year: 2021,
          tmdbId: 438631,
        });
      }
      if (url.includes("jellyfin.test") && url.includes("/Library/Refresh")) {
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/requested/radarr/7",
    });
    expect(response.statusCode).toBe(200);

    const persisted = JSON.parse(readFileSync(attributionPath, "utf8")) as {
      entries: unknown[];
    };
    expect(persisted.entries).toEqual([]);
    await app.close();
  });

  it("deletes a series and tolerates queue records already removed", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    installFetch((url, init) => {
      if (url.includes("sonarr.test") && url.includes("/api/v3/queue?")) {
        return jsonResponse({
          records: [
            { id: 21, seriesId: 42, title: "Example Show S01E01" },
            { id: 22, seriesId: 42, title: "Example Show S01E02" },
          ],
        });
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/queue/21")) {
        return new Response(null, { status: 200 });
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/queue/22")) {
        return jsonResponse({ message: "Not found" }, 404);
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/series/42")) {
        calls.push({ url, method: init?.method });
        return new Response(null, { status: 200 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/requested/sonarr/42",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: "cancelled",
      service: "sonarr",
      kind: "series",
      id: 42,
      queueRemoved: 2,
    });
    const deletes = calls.filter((call) => call.method === "DELETE");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]?.url).toContain("deleteFiles=true");
    await app.close();
  });

  it("removes persisted release-search snapshots when a series is deleted", async () => {
    const config = makeConfig();
    installFetch((url, init) => {
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series/42") && init?.method !== "PUT" && init?.method !== "DELETE") {
        return jsonResponse({
          id: 42,
          title: "Example Show",
          seasons: [{ seasonNumber: 1, monitored: false }],
        });
      }
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/indexer")) {
        return jsonResponse([{ id: 1, name: "EZTV (Prowlarr)" }]);
      }
      if (url.includes("prowlarr.test") && url.endsWith("/api/v1/indexer")) {
        return jsonResponse([{ id: 1, name: "EZTV", enable: true }]);
      }
      if (url.includes("/api/v3/parse")) {
        return arrParseResponse(url, new URL(url).searchParams.get("title") ?? "");
      }
      if (url.includes("prowlarr.test") && url.includes("/api/v1/search")) {
        return jsonResponse([
          {
            guid: "cache-me",
            title: "Example.Show.S01.1080p",
            size: 2_000,
            indexerId: 1,
            indexer: "EZTV",
            protocol: "torrent",
            seeders: 80,
          },
        ]);
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/queue?")) {
        return jsonResponse({ records: [] });
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/series/42?") && init?.method === "DELETE") {
        return new Response(null, { status: 200 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    await waitForCachedReleases(app, "/api/library/shows/sonarr/42/releases?season=1");
    const cacheFile = path.join(
      config.serverDir,
      "cache",
      "releases",
      "prowlarr",
      "series-42",
      "s1.json",
    );
    expect(existsSync(cacheFile)).toBe(true);

    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/requested/sonarr/42",
    });
    expect(response.statusCode).toBe(200);
    expect(existsSync(cacheFile)).toBe(false);
    await app.close();
  });

  it("removes matching qBittorrent torrents before deleting a title", async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-test-key";
    installFetch((url, init) => {
      if (url.includes("sonarr.test") && url.includes("/api/v3/queue?")) {
        return jsonResponse({ records: [] });
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/series/42")) {
        if (init?.method === "DELETE") {
          calls.push({ url, method: init.method });
          return new Response(null, { status: 200 });
        }
        return jsonResponse({ id: 42, title: "Example Show", tvdbId: 1234 });
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([
          {
            hash: "show-hash",
            name: "Example.Show.S01.1080p",
            category: "tv",
            progress: 1,
            size: 1000,
            state: "stalledUP",
          },
          {
            // Anime names may not match; churn's own tag does.
            hash: "tagged-hash",
            name: "[Group] Rei no Bangumi [1080p]",
            tags: "churn-direct, churn-series-42",
            category: "tv",
            progress: 1,
            size: 1000,
            state: "stalledUP",
          },
          {
            hash: "unrelated-hash",
            tags: "churn-direct, churn-series-43",
            name: "Other.Show.S01.1080p",
            category: "tv",
            progress: 1,
            size: 1000,
            state: "stalledUP",
          },
        ]);
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/delete") {
        calls.push({
          url,
          method: init?.method,
          body: typeof init?.body === "string" ? init.body : undefined,
        });
        return new Response(null, { status: 200 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/requested/sonarr/42",
    });

    expect(response.statusCode).toBe(200);
    expect(calls.find((call) => call.url.includes("/api/v3/series/42"))?.method).toBe(
      "DELETE",
    );
    const deleteIndexes = calls.flatMap((call, index) =>
      call.url.endsWith("/api/v2/torrents/delete") ? [index] : [],
    );
    const arrDeleteIndex = calls.findIndex(
      (call) => call.url.includes("/api/v3/series/42") && call.method === "DELETE",
    );
    expect(deleteIndexes).toHaveLength(2);
    expect(Math.max(...deleteIndexes)).toBeLessThan(arrDeleteIndex);
    const removed = calls
      .filter((call) => call.url.endsWith("/api/v2/torrents/delete"))
      .map((call) => new URLSearchParams(call.body));
    expect(removed.map((body) => body.get("hashes")).sort()).toEqual(["show-hash", "tagged-hash"]);
    expect(removed.every((body) => body.get("deleteFiles") === "true")).toBe(true);
    await app.close();
  });

  it("clears attribution and deletes from Radarr when Jellyfin deletion fails", async () => {
    const config = makeConfig({
      jellyfin: {
        id: "jellyfin",
        name: "Jellyfin",
        url: "http://jellyfin.test:8096",
        apiKey: "jellyfin-key",
      },
    });
    config.qbittorrent.apiKey = "qbt-test-key";
    mkdirSync(config.stateDir, { recursive: true });
    const attributionPath = path.join(config.stateDir, "media-attribution.json");
    writeFileSync(
      attributionPath,
      JSON.stringify({
        version: 1,
        entries: [
          {
            key: "movie:tmdb:1170608",
            addedBy: { id: "user-marcus", name: "Marcus" },
            addedAt: "2026-12-26T13:57:16.976Z",
          },
        ],
      }),
      "utf8",
    );
    const order: string[] = [];
    installFetch((url, init) => {
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([
          {
            hash: "dune-hash",
            name: "Dune: Part Three (2026) (1080P)",
            tags: "churn-direct, churn-movie-52",
            progress: 1,
            size: 1000,
            state: "stalledUP",
          },
        ]);
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/delete") {
        order.push("qbt-delete");
        return new Response(null, { status: 200 });
      }
      if (url.includes("radarr.test") && url.includes("/api/v3/queue?")) {
        return jsonResponse({ records: [] });
      }
      if (url.includes("radarr.test") && url.includes("/api/v3/movie/52")) {
        if (init?.method === "DELETE") {
          order.push("arr-delete");
          return new Response(null, { status: 200 });
        }
        return jsonResponse({
          id: 52,
          title: "Dune: Part Three",
          year: 2026,
          tmdbId: 1170608,
        });
      }
      if (url.includes("jellyfin.test") && url.includes("/Items?")) {
        return jsonResponse({
          Items: [
            {
              Id: "jf-dune",
              Name: "Dune: Part Three",
              Type: "Movie",
              ProductionYear: 2026,
              ProviderIds: { Tmdb: "1170608" },
            },
          ],
        });
      }
      if (
        url.includes("jellyfin.test") &&
        url.endsWith("/Items/jf-dune") &&
        init?.method === "DELETE"
      ) {
        order.push("jellyfin-delete");
        return new Response("Directory not empty", { status: 500 });
      }
      if (url.includes("jellyfin.test") && url.includes("/Library/Refresh")) {
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/requested/radarr/52",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().status).toBe("cancelled");
    // Torrent handles released before Jellyfin/Radarr touch files on disk.
    expect(order).toEqual(["qbt-delete", "jellyfin-delete", "arr-delete"]);
    const persisted = JSON.parse(readFileSync(attributionPath, "utf8")) as {
      entries: unknown[];
    };
    expect(persisted.entries).toEqual([]);
    await app.close();
  });

  it("rejects unknown services and invalid ids", async () => {
    const app = await buildAuthedServer(makeConfig());
    const badService = await app.inject({
      method: "DELETE",
      url: "/api/library/requested/foo/1",
    });
    expect(badService.statusCode).toBe(400);
    expect(badService.json().error.code).toBe("invalid_request");

    const badId = await app.inject({
      method: "DELETE",
      url: "/api/library/requested/radarr/not-a-number",
    });
    expect(badId.statusCode).toBe(400);
    expect(badId.json().error.code).toBe("invalid_request");
    await app.close();
  });
});

describe("library images", () => {
  it("proxies the image with cache headers", async () => {
    const config = makeConfig({
      jellyfin: {
        id: "jellyfin",
        name: "Jellyfin",
        url: "http://jellyfin.test:8096",
        apiKey: "jellyfin-key",
      },
    });

    const mock = installFetch((url) => {
      expect(url).toContain("/Items/movie-1/Images/Primary");
      expect(url).toContain("tag=poster-tag");
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "GET",
      url: "/api/library/images/movie-1?tag=poster-tag&maxWidth=400",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("image/png");
    expect(response.headers["cache-control"]).toContain("max-age=86400");
    expect(response.rawPayload).toEqual(Buffer.from([1, 2, 3]));
    expect(mock).toHaveBeenCalledOnce();
    await app.close();
  });

  it("rejects invalid ids and query parameters", async () => {
    const app = await buildAuthedServer(makeConfig());
    const badId = await app.inject({ method: "GET", url: "/api/library/images/bad!id" });
    expect(badId.statusCode).toBe(400);
    expect(badId.json().error.code).toBe("invalid_request");

    const badTag = await app.inject({
      method: "GET",
      url: "/api/library/images/movie-1?tag=not%20allowed",
    });
    expect(badTag.statusCode).toBe(400);
    expect(badTag.json().error.code).toBe("invalid_request");

    const badSize = await app.inject({
      method: "GET",
      url: "/api/library/images/movie-1?maxWidth=9999",
    });
    expect(badSize.statusCode).toBe(400);
    await app.close();
  });

  it("returns 404 for a missing upstream image", async () => {
    const config = makeConfig({
      jellyfin: {
        id: "jellyfin",
        name: "Jellyfin",
        url: "http://jellyfin.test:8096",
        apiKey: "jellyfin-key",
      },
    });
    installFetch(() => jsonResponse({}, 404));

    const app = await buildAuthedServer(config);
    const response = await app.inject({ method: "GET", url: "/api/library/images/movie-1" });
    expect(response.statusCode).toBe(404);
    await app.close();
  });
});

describe("service links and unknown routes", () => {
  it("redirects known services and rejects unknown ids", async () => {
    const app = await buildAuthedServer(makeConfig());
    const known = await app.inject({ method: "GET", url: "/api/services/sonarr/open" });
    expect(known.statusCode).toBe(302);
    expect(known.headers.location).toBe("http://sonarr.test:8989");

    const unknown = await app.inject({ method: "GET", url: "/api/services/nope/open" });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.code).toBe("unknown_service");
    await app.close();
  });

  it("redirects loopback services to the host the browser used", async () => {
    const app = await buildAuthedServer(
      makeConfig({
        jellyfin: { id: "jellyfin", name: "Jellyfin", url: "http://127.0.0.1:8096" },
        sonarr: {
          id: "sonarr",
          name: "Sonarr",
          url: "http://127.0.0.1:8989",
          apiKey: "sonarr-key",
        },
      }),
    );
    const response = await app.inject({
      method: "GET",
      url: "/api/services/sonarr/open",
      headers: { host: "100.90.93.111:4000" },
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("http://100.90.93.111:8989");
    await app.close();
  });

  it("returns a JSON envelope for unknown API routes", async () => {
    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({ method: "GET", url: "/api/nope" });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe("not_found");
    await app.close();
  });
});

const profiles = [
  { id: 1, name: "Any" },
  { id: 4, name: "HD-1080p" },
  { id: 6, name: "HD - 720p/1080p" },
];

const rootFolders = [
  { id: 1, path: "/data/media/tv", accessible: true, freeSpace: 123 },
  { id: 2, path: "/data/media/movies", accessible: true },
];

const seriesLookup = {
  title: "Severance",
  year: 2022,
  tvdbId: 371980,
  tmdbId: 95396,
  network: "Apple TV",
  ratings: { value: 8.6, votes: 400_000 },
  seasons: [
    { seasonNumber: 0, monitored: false },
    { seasonNumber: 1, monitored: true },
  ],
  images: [{ coverType: "poster", url: "/MediaCoverProxy/abc/poster.jpg", remoteUrl: "https://image.tmdb.org/t/p/original/abc-poster.jpg" }],
};

const movieLookup = {
  title: "Dune",
  year: 2021,
  path: "/data/media/movies/Dune (2021)",
  tmdbId: 438631,
  imdbId: "tt1160419",
  ratings: { imdb: { value: 8, votes: 1_101_251 } },
  images: [{ coverType: "poster", url: "/MediaCoverProxy/def/poster.jpg", remoteUrl: "https://image.tmdb.org/t/p/original/def-poster.jpg" }],
};

function readBody(init?: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
}

function sentToProwlarr(urls: string[]): boolean {
  return urls.some((url) => url.includes("prowlarr.test"));
}

describe("request options", () => {
  it("returns profiles, root folders and preferred defaults", async () => {
    installFetch((url) => {
      if (url.includes("/qualityprofile")) return jsonResponse(profiles);
      if (url.includes("/rootfolder")) return jsonResponse(rootFolders);
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({ method: "GET", url: "/api/requests/options" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(body.services.sonarr).toMatchObject({
      state: "ok",
      defaults: {
        qualityProfileId: 6,
        rootFolderPath: "/data/media/tv",
      },
    });
    expect(body.services.radarr.defaults.monitor).toBeUndefined();
    expect(body.services.radarr.rootFolders).toEqual([
      { path: "/data/media/tv", accessible: true, freeSpace: 123 },
      { path: "/data/media/movies", accessible: true, freeSpace: undefined },
    ]);
    await app.close();
  });

  it("waits past the quick status timeout for slow Sonarr options", async () => {
    installFetch(async (url) => {
      await new Promise((resolve) => setTimeout(resolve, 650));
      if (url.includes("/qualityprofile")) return jsonResponse(profiles);
      if (url.includes("/rootfolder")) return jsonResponse(rootFolders);
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({ method: "GET", url: "/api/requests/options" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.services.sonarr.state).toBe("ok");
    expect(body.services.radarr.state).toBe("ok");
    await app.close();
  });

  it("degrades cleanly when one app has no API key", async () => {
    installFetch((url) => {
      if (url.includes("/qualityprofile")) return jsonResponse(profiles);
      if (url.includes("/rootfolder")) return jsonResponse(rootFolders);
      throw new Error(`unexpected URL ${url}`);
    });
    const app = await buildAuthedServer(
      makeConfig({
        sonarr: { id: "sonarr", name: "Sonarr", url: "http://sonarr.test:8989", apiKey: undefined },
      }),
    );
    const response = await app.inject({ method: "GET", url: "/api/requests/options" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.services.sonarr.state).toBe("unconfigured");
    expect(body.services.radarr.state).toBe("ok");
    await app.close();
  });
});

describe("discover", () => {
  function writeCatalog(config: AppConfig, entries: unknown[]): void {
    const directory = path.join(config.serverDir, ".churn-cache", "imdb");
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, "top.json"), JSON.stringify(entries), "utf8");
  }

  it("returns the local catalogue with poster artwork from Radarr and Sonarr", async () => {
    const config = makeConfig();
    writeCatalog(config, [
      {
        tconst: "tt100",
        kind: "movie",
        title: "Top Movie",
        year: 2000,
        rating: 9.3,
        votes: 500000,
        genres: ["Drama", "Crime"],
      },
      {
        tconst: "tt200",
        kind: "series",
        title: "Top Show",
        year: 2005,
        rating: 9.1,
        votes: 400000,
        genres: ["Drama", "Thriller"],
      },
    ]);
    installFetch((url) => {
      if (
        url.includes("radarr.test") &&
        url.includes("/api/v3/movie/lookup") &&
        url.includes("term=imdb%3Att100")
      ) {
        return jsonResponse([
          {
            imdbId: "TT100",
            images: [
              {
                coverType: "poster",
                remoteUrl: "https://image.tmdb.org/t/p/original/movie.jpg",
              },
            ],
          },
        ]);
      }
      if (
        url.includes("sonarr.test") &&
        url.includes("/api/v3/series/lookup") &&
        url.includes("term=imdb%3Att200")
      ) {
        return jsonResponse([
          {
            imdbId: "tt200",
            images: [
              {
                coverType: "poster",
                remoteUrl: "https://image.tmdb.org/t/p/original/show.jpg",
              },
            ],
          },
        ]);
      }
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie")) {
        return jsonResponse([]);
      }
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series")) {
        return jsonResponse([]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({ method: "GET", url: "/api/discover" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(body).toEqual({
      results: [
        {
          key: "movie:tt100",
          kind: "movie",
          imdbId: "tt100",
          title: "Top Movie",
          year: 2000,
          rating: 9.3,
          votes: 500000,
          genres: ["Drama", "Crime"],
          imageUrl:
            "/api/search/images/radarr?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Foriginal%2Fmovie.jpg",
          inLibrary: false,
        },
        {
          key: "series:tt200",
          kind: "series",
          imdbId: "tt200",
          title: "Top Show",
          year: 2005,
          rating: 9.1,
          votes: 400000,
          genres: ["Drama", "Thriller"],
          imageUrl:
            "/api/search/images/sonarr?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Foriginal%2Fshow.jpg",
          inLibrary: false,
        },
      ],
      total: 2,
      page: 1,
      pageCount: 1,
      genres: ["Crime", "Drama", "Thriller"],
    });
    await app.close();
  });

  it("reports a missing catalogue with the build script guidance", async () => {
    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({ method: "GET", url: "/api/discover" });
    const body = response.json();

    expect(response.statusCode).toBe(503);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(body.error.code).toBe("catalog_unavailable");
    expect(body.error.message).toContain("node scripts/build-imdb-catalog.mjs");
    await app.close();
  });

  it("keeps the card when poster lookup fails", async () => {
    const config = makeConfig();
    writeCatalog(config, [
      {
        tconst: "tt300",
        kind: "movie",
        title: "Broken Poster",
        year: 1999,
        rating: 8.7,
        votes: 120000,
        genres: ["Drama"],
      },
    ]);
    installFetch((url) => {
      if (url.includes("radarr.test") && url.includes("/api/v3/movie/lookup")) {
        return jsonResponse({ message: "boom" }, 500);
      }
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie")) {
        return jsonResponse([]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({ method: "GET", url: "/api/discover" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.results).toEqual([
      {
        key: "movie:tt300",
        kind: "movie",
        imdbId: "tt300",
        title: "Broken Poster",
        year: 1999,
        rating: 8.7,
        votes: 120000,
        genres: ["Drama"],
        inLibrary: false,
      },
    ]);
    await app.close();
  });

  it("filters by type and genre and paginates the catalogue", async () => {
    const config = makeConfig();
    writeCatalog(
      config,
      Array.from({ length: 30 }, (_, index) => ({
        tconst: `tt${1000 + index}`,
        kind: index % 2 === 0 ? "movie" : "series",
        title: `Title ${index + 1}`,
        year: 2000 + index,
        rating: 9 - index / 100,
        votes: 500000 - index,
        genres:
          index % 2 === 0
            ? index % 3 === 0
              ? ["Drama", "Crime"]
              : ["Comedy"]
            : index % 3 === 0
              ? ["Drama"]
              : ["Mystery"],
      })),
    );
    installFetch((url) => {
      if (url.includes("/lookup")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/api/v3/movie") || url.endsWith("/api/v3/series")) {
        return jsonResponse([]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const firstResponse = await app.inject({ method: "GET", url: "/api/discover?pageSize=9" });
    const firstBody = firstResponse.json();

    expect(firstResponse.statusCode).toBe(200);
    expect(firstBody.total).toBe(30);
    expect(firstBody.page).toBe(1);
    expect(firstBody.pageCount).toBe(4);
    expect(firstBody.genres).toEqual(["Comedy", "Crime", "Drama", "Mystery"]);
    expect(firstBody.results).toHaveLength(9);
    expect(firstBody.results[0]).toMatchObject({
      key: "movie:tt1000",
      kind: "movie",
      genres: ["Drama", "Crime"],
    });
    expect(firstBody.results[8].key).toBe("movie:tt1008");

    const secondResponse = await app.inject({
      method: "GET",
      url: "/api/discover?page=2&pageSize=9",
    });
    const secondBody = secondResponse.json();

    expect(secondBody.page).toBe(2);
    expect(secondBody.results).toHaveLength(9);
    expect(secondBody.results[0].key).toBe("series:tt1009");

    const filteredResponse = await app.inject({
      method: "GET",
      url: "/api/discover?kind=movie&genre=Drama",
    });
    const filteredBody = filteredResponse.json();

    expect(filteredResponse.statusCode).toBe(200);
    expect(filteredBody.total).toBe(5);
    expect(filteredBody.pageCount).toBe(1);
    expect(filteredBody.genres).toEqual(["Comedy", "Crime", "Drama"]);
    expect(
      filteredBody.results.map((result: { imdbId: string }) => result.imdbId),
    ).toEqual(["tt1000", "tt1006", "tt1012", "tt1018", "tt1024"]);

    const seriesResponse = await app.inject({
      method: "GET",
      url: "/api/discover?kind=series&genre=Mystery",
    });
    const seriesBody = seriesResponse.json();

    expect(seriesBody.total).toBe(10);
    expect(seriesBody.genres).toEqual(["Drama", "Mystery"]);
    await app.close();
  });

  it("applies minimum vote and rating filters", async () => {
    const config = makeConfig();
    writeCatalog(config, [
      {
        tconst: "tt1",
        kind: "movie",
        title: "Crowd Favorite",
        year: 2000,
        rating: 9.2,
        votes: 200000,
        genres: ["Drama"],
      },
      {
        tconst: "tt2",
        kind: "movie",
        title: "Solid",
        year: 2001,
        rating: 8.0,
        votes: 20000,
        genres: ["Drama"],
      },
      {
        tconst: "tt3",
        kind: "movie",
        title: "Low Rated",
        year: 2002,
        rating: 7.0,
        votes: 200000,
        genres: ["Drama"],
      },
      {
        tconst: "tt4",
        kind: "movie",
        title: "Low Votes",
        year: 2003,
        rating: 9.0,
        votes: 500,
        genres: ["Drama"],
      },
    ]);
    installFetch((url) => {
      if (url.includes("/lookup")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/api/v3/movie") || url.endsWith("/api/v3/series")) {
        return jsonResponse([]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const defaultsResponse = await app.inject({ method: "GET", url: "/api/discover" });
    const defaultsBody = defaultsResponse.json();

    expect(defaultsResponse.statusCode).toBe(200);
    expect(
      defaultsBody.results.map((result: { imdbId: string }) => result.imdbId),
    ).toEqual(["tt1", "tt2"]);

    const relaxedResponse = await app.inject({
      method: "GET",
      url: "/api/discover?minVotes=100&minRating=0",
    });
    const relaxedBody = relaxedResponse.json();

    expect(relaxedBody.total).toBe(4);

    const strictRatingResponse = await app.inject({
      method: "GET",
      url: "/api/discover?minRating=8.5",
    });
    const strictRatingBody = strictRatingResponse.json();

    expect(
      strictRatingBody.results.map((result: { imdbId: string }) => result.imdbId),
    ).toEqual(["tt1"]);

    const strictVotesResponse = await app.inject({
      method: "GET",
      url: "/api/discover?minVotes=200000&minRating=7",
    });
    const strictVotesBody = strictVotesResponse.json();

    expect(
      strictVotesBody.results.map((result: { imdbId: string }) => result.imdbId),
    ).toEqual(["tt1", "tt3"]);
    await app.close();
  });

  it("marks titles already in Radarr and Sonarr with library links", async () => {
    const config = makeConfig();
    writeCatalog(config, [
      {
        tconst: "tt100",
        kind: "movie",
        title: "Owned Movie",
        year: 2001,
        rating: 9.2,
        votes: 300000,
        genres: ["Drama"],
      },
      {
        tconst: "tt200",
        kind: "series",
        title: "Owned Show",
        year: 2002,
        rating: 9.0,
        votes: 200000,
        genres: ["Comedy"],
      },
    ]);
    installFetch((url) => {
      if (url.includes("radarr.test")) {
        if (url.includes("/movie/lookup")) return jsonResponse([]);
        if (url.endsWith("/api/v3/movie")) {
          return jsonResponse([{ imdbId: "TT100", id: 42 }]);
        }
      }
      if (url.includes("sonarr.test")) {
        if (url.includes("/series/lookup")) return jsonResponse([]);
        if (url.endsWith("/api/v3/series")) {
          return jsonResponse([{ imdbId: "tt200", id: 17 }]);
        }
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({ method: "GET", url: "/api/discover" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.results).toEqual([
      {
        key: "movie:tt100",
        kind: "movie",
        imdbId: "tt100",
        title: "Owned Movie",
        year: 2001,
        rating: 9.2,
        votes: 300000,
        genres: ["Drama"],
        inLibrary: true,
        libraryHref: "#/library/movie/radarr/42",
      },
      {
        key: "series:tt200",
        kind: "series",
        imdbId: "tt200",
        title: "Owned Show",
        year: 2002,
        rating: 9.0,
        votes: 200000,
        genres: ["Comedy"],
        inLibrary: true,
        libraryHref: "#/library/show/sonarr/17",
      },
    ]);
    await app.close();
  });

  it("reports unknown library state when an Arr list fails", async () => {
    const config = makeConfig();
    writeCatalog(config, [
      {
        tconst: "tt400",
        kind: "movie",
        title: "Unreachable Library",
        year: 2004,
        rating: 8.6,
        votes: 150000,
        genres: ["Drama"],
      },
    ]);
    installFetch((url) => {
      if (url.includes("radarr.test")) {
        if (url.includes("/movie/lookup")) {
          return jsonResponse([
            {
              imdbId: "tt400",
              images: [
                {
                  coverType: "poster",
                  remoteUrl: "https://image.tmdb.org/t/p/original/unreachable.jpg",
                },
              ],
            },
          ]);
        }
        if (url.endsWith("/api/v3/movie")) {
          return jsonResponse({ message: "boom" }, 500);
        }
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({ method: "GET", url: "/api/discover" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.results).toEqual([
      {
        key: "movie:tt400",
        kind: "movie",
        imdbId: "tt400",
        title: "Unreachable Library",
        year: 2004,
        rating: 8.6,
        votes: 150000,
        genres: ["Drama"],
        imageUrl:
          "/api/search/images/radarr?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Foriginal%2Funreachable.jpg",
        inLibrary: null,
      },
    ]);
    await app.close();
  });
});

describe("search", () => {
  it("merges Sonarr and Radarr results and marks library matches", async () => {
    installFetch((url) => {
      if (url.includes("jellyfin.test") && url.includes("/Users/test-user/Views")) {
        return jsonResponse({ Items: [] });
      }
      if (url.includes("sonarr.test")) {
        if (url.includes("/series/lookup")) {
          return jsonResponse([seriesLookup, { title: "Bad", tvdbId: undefined }]);
        }
        if (url.endsWith("/api/v3/series")) return jsonResponse([{ tvdbId: 371980 }]);
      }
      if (url.includes("radarr.test")) {
        if (url.includes("/movie/lookup")) return jsonResponse([movieLookup]);
        if (url.endsWith("/api/v3/movie")) return jsonResponse([]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({ method: "GET", url: "/api/search?q=dune" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.query).toBe("dune");
    expect(body.results).toHaveLength(2);
    // Ranked by title match: `dune` is an exact title for the movie and no
    // match at all for Severance, regardless of upstream ordering.
    expect(body.results[0]).toMatchObject({
      key: "movie:438631",
      inLibrary: false,
      available: false,
      imageUrl: "/api/search/images/radarr?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Foriginal%2Fdef-poster.jpg",
    });
    expect(body.results[1]).toMatchObject({
      key: "series:371980",
      inLibrary: true,
      available: false,
    });
    expect(body.services).toEqual([
      { id: "sonarr", state: "ok", count: 1, detail: undefined },
      { id: "radarr", state: "ok", count: 1, detail: undefined },
    ]);
    await app.close();
  });

  it("marks Jellyfin titles as available without using arr file state", async () => {
    installFetch((url) => {
      if (url.includes("jellyfin.test") && url.includes("/Users/test-user/Views")) {
        return jsonResponse({ Items: [{ Id: "tv" }, { Id: "movies" }] });
      }
      if (url.includes("jellyfin.test") && url.includes("/Users/test-user/Items?")) {
        if (url.includes("ParentId=tv")) {
          return jsonResponse({
            Items: [
              {
                Id: "jf-series",
                Name: "Severance",
                Type: "Series",
                ProviderIds: { Tvdb: "371980" },
              },
            ],
          });
        }
        return jsonResponse({
          Items: [
            {
              Id: "jf-movie",
              Name: "Dune",
              Type: "Movie",
              ProviderIds: { Tmdb: "438631" },
            },
          ],
        });
      }
      if (url.includes("sonarr.test")) {
        if (url.includes("/series/lookup")) return jsonResponse([seriesLookup]);
        if (url.endsWith("/api/v3/series")) {
          return jsonResponse([
            {
              tvdbId: 371980,
              statistics: {
                episodeFileCount: 0,
                totalEpisodeCount: 9,
                percentOfEpisodes: 0,
              },
            },
          ]);
        }
      }
      if (url.includes("radarr.test")) {
        if (url.includes("/movie/lookup")) return jsonResponse([movieLookup]);
        if (url.endsWith("/api/v3/movie")) {
          return jsonResponse([{ tmdbId: 438631, hasFile: false }]);
        }
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({ method: "GET", url: "/api/search?q=dune" });
    const body = response.json();

    expect(body.results[0]).toMatchObject({
      key: "movie:438631",
      inLibrary: true,
      available: true,
    });
    expect(body.results[1]).toMatchObject({
      key: "series:371980",
      inLibrary: true,
      available: true,
    });
    await app.close();
  });

  it("keeps the other app's results when one lookup fails", async () => {
    installFetch((url) => {
      if (url.includes("sonarr.test")) {
        if (url.includes("/series/lookup")) return jsonResponse([seriesLookup]);
        return jsonResponse([]);
      }
      throw new Error("connection refused");
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({ method: "GET", url: "/api/search?q=severance" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.results).toHaveLength(1);
    expect(body.services[0].state).toBe("ok");
    expect(body.services[1].state).toBe("unreachable");
    await app.close();
  });

  it("returns inLibrary null when the library list fails", async () => {
    installFetch((url) => {
      if (url.includes("sonarr.test")) {
        if (url.includes("/series/lookup")) return jsonResponse([seriesLookup]);
        throw new Error("library unavailable");
      }
      return jsonResponse([]);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({ method: "GET", url: "/api/search?q=severance" });
    const body = response.json();

    expect(body.results[0].inLibrary).toBeNull();
    expect(body.services[0].state).toBe("ok");
    expect(body.services[0].detail).toContain("Could not check");
    await app.close();
  });

  it("waits past the quick status timeout for a slow Sonarr lookup", async () => {
    installFetch(async (url) => {
      if (url.includes("sonarr.test")) {
        await new Promise((resolve) => setTimeout(resolve, 650));
        if (url.includes("/series/lookup")) return jsonResponse([seriesLookup]);
        if (url.endsWith("/api/v3/series")) return jsonResponse([]);
      }
      if (url.includes("radarr.test")) {
        if (url.includes("/movie/lookup")) return jsonResponse([]);
        if (url.endsWith("/api/v3/movie")) return jsonResponse([]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({ method: "GET", url: "/api/search?q=severance" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.services[0]).toMatchObject({ id: "sonarr", state: "ok", count: 1 });
    expect(body.results).toHaveLength(1);
    await app.close();
  });

  it("retries a stalled SkyHook lookup once", async () => {
    let lookups = 0;
    installFetch((url) => {
      if (url.includes("sonarr.test")) {
        if (url.includes("/series/lookup")) {
          lookups += 1;
          if (lookups === 1) throw timeoutError();
          return jsonResponse([seriesLookup]);
        }
        return jsonResponse([]);
      }
      return jsonResponse([]);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({ method: "GET", url: "/api/search?q=severance" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.services[0]).toMatchObject({ id: "sonarr", state: "ok", count: 1 });
    expect(body.results).toHaveLength(1);
    expect(lookups).toBe(2);
    await app.close();
  });

  it("stops retrying after the second stall", async () => {
    let lookups = 0;
    installFetch((url) => {
      if (url.includes("sonarr.test")) {
        if (url.includes("/series/lookup")) {
          lookups += 1;
          throw timeoutError();
        }
        return jsonResponse([]);
      }
      return jsonResponse([]);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({ method: "GET", url: "/api/search?q=severance" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.services[0].state).toBe("unreachable");
    expect(body.results).toHaveLength(0);
    expect(lookups).toBe(2);
    await app.close();
  });

  it("searches for a one-character title", async () => {
    installFetch((url) => {
      if (url.includes("/movie/lookup?term=9")) {
        return jsonResponse([{ title: "9", year: 2009, tmdbId: 12244 }]);
      }
      return jsonResponse([]);
    });
    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({ method: "GET", url: "/api/search?q=9" });
    expect(response.statusCode).toBe(200);
    expect(response.json().results).toMatchObject([{ key: "movie:12244", title: "9" }]);
    await app.close();
  });

  it("validates the query", async () => {
    const app = await buildAuthedServer(makeConfig());
    expect((await app.inject({ method: "GET", url: "/api/search?q=%20" })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/search" })).statusCode).toBe(400);
    expect(
      (await app.inject({ method: "GET", url: `/api/search?q=${"x".repeat(121)}` })).statusCode,
    ).toBe(400);
    await app.close();
  });
});

describe("search images", () => {
  it("proxies an allowlisted artwork URL", async () => {
    const mock = installFetch((url) => {
      expect(url).toBe("https://image.tmdb.org/t/p/original/abc-poster.jpg");
      return new Response(new Uint8Array([9, 8, 7]), {
        status: 200,
        headers: { "content-type": "image/jpeg" },
      });
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "GET",
      url: "/api/search/images/sonarr?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Foriginal%2Fabc-poster.jpg",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("image/jpeg");
    expect(response.headers["cache-control"]).toContain("max-age=86400");
    expect(response.rawPayload).toEqual(Buffer.from([9, 8, 7]));
    expect(mock).toHaveBeenCalledOnce();
    await app.close();
  });

  it("rejects unknown services and non-allowlisted URLs", async () => {
    const app = await buildAuthedServer(makeConfig());
    const unknown = await app.inject({
      method: "GET",
      url: "/api/search/images/jellyfin?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Foriginal%2Fabc-poster.jpg",
    });
    expect(unknown.statusCode).toBe(404);

    for (const url of [
      "https://evil.test/poster.jpg",
      "http://image.tmdb.org/t/p/original/poster.jpg",
      "https://127.0.0.1/poster.jpg",
      "/MediaCoverProxy/abc/poster.jpg",
    ]) {
      const bad = await app.inject({
        method: "GET",
        url: `/api/search/images/sonarr?url=${encodeURIComponent(url)}`,
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error.code).toBe("invalid_url");
    }
    await app.close();
  });

  it("returns 404 for a missing image", async () => {
    installFetch(() => new Response(null, { status: 404 }));
    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "GET",
      url: "/api/search/images/sonarr?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Foriginal%2Fabc-poster.jpg",
    });
    expect(response.statusCode).toBe(404);
    await app.close();
  });
});

describe("create requests", () => {
  it("adds a movie unmonitored, caches metadata and starts a background search", async () => {
    let posted: Record<string, unknown> | undefined;
    let command: Record<string, unknown> | undefined;
    let grabbed: Record<string, unknown> | undefined;
    const requestedUrls: string[] = [];
    installFetch((url, init) => {
      requestedUrls.push(url);
      if (url.includes("/movie/lookup")) return jsonResponse([movieLookup]);
      if (url.endsWith("/api/v3/movie")) {
        if (init?.method === "POST") {
          posted = readBody(init);
          return jsonResponse({ ...movieLookup, id: 7 });
        }
        return jsonResponse([]);
      }
      if (url.endsWith("/api/v3/release") && init?.method === "POST") {
        grabbed = readBody(init);
        return jsonResponse({ id: 1 });
      }
      if (url.endsWith("/api/v3/command") && init?.method === "POST") {
        command = readBody(init);
        return jsonResponse({ id: 1 });
      }
      if (url.includes("/qualityprofile")) return jsonResponse(profiles);
      if (url.includes("/rootfolder")) return jsonResponse(rootFolders);
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "POST",
      url: "/api/requests",
      payload: { kind: "movie", tmdbId: 438631 },
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body).toMatchObject({
      status: "added",
      service: "radarr",
      title: "Dune",
      id: 7,
      searching: true,
    });
    expect(body).not.toHaveProperty("downloads");
    expect(posted).toMatchObject({
      title: "Dune",
      tmdbId: 438631,
      qualityProfileId: 6,
      rootFolderPath: "/data/media/tv",
      monitored: false,
      minimumAvailability: "released",
      addOptions: { searchForMovie: false },
    });
    expect(posted).not.toHaveProperty("id");
    expect(command).toBeUndefined();
    expect(grabbed).toBeUndefined();
    expect(requestedUrls.some((url) => url.includes("/api/v3/release"))).toBe(false);
    await app.close();
  });

  it("records the signed-in user as the title's adder", async () => {
    let added = false;
    installFetch((url, init) => {
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series")) {
        return jsonResponse([]);
      }
      if (url.includes("/movie/lookup")) return jsonResponse([movieLookup]);
      if (url.endsWith("/api/v3/movie")) {
        if (init?.method === "POST") {
          added = true;
          return jsonResponse({ ...movieLookup, id: 7 });
        }
        return jsonResponse(added ? [{ ...movieLookup, id: 7 }] : []);
      }
      if (url.endsWith("/api/v3/release") && init?.method === "POST") {
        return jsonResponse({ id: 1 });
      }
      if (url.endsWith("/api/v3/command") && init?.method === "POST") {
        return jsonResponse({ id: 1 });
      }
      if (url.includes("/qualityprofile")) return jsonResponse(profiles);
      if (url.includes("/rootfolder")) return jsonResponse(rootFolders);
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const addedResponse = await app.inject({
      method: "POST",
      url: "/api/requests",
      payload: { kind: "movie", tmdbId: 438631 },
    });
    expect(addedResponse.statusCode).toBe(200);

    const response = await app.inject({ method: "GET", url: "/api/library/requested" });
    const body = response.json();
    expect(body.items[0]).toMatchObject({
      key: "movie:438631",
      addedBy: { id: "test-user", name: "tester" },
    });
    await app.close();
  });

  it("does not claim an existing title that was already in the library", async () => {
    const config = makeConfig();
    mkdirSync(config.stateDir, { recursive: true });
    writeFileSync(
      path.join(config.stateDir, "media-attribution.json"),
      JSON.stringify({
        version: 1,
        entries: [
          {
            key: "movie:tmdb:438631",
            addedBy: { id: "original-user", name: "Original" },
            addedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      }),
      "utf8",
    );

    installFetch((url, init) => {
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series")) {
        return jsonResponse([]);
      }
      if (url.includes("/movie/lookup")) return jsonResponse([movieLookup]);
      if (url.endsWith("/api/v3/movie")) {
        if (init?.method === "POST") throw new Error("must not add a duplicate");
        return jsonResponse([{ ...movieLookup, id: 9 }]);
      }
      if (url.includes("/qualityprofile")) return jsonResponse(profiles);
      if (url.includes("/rootfolder")) return jsonResponse(rootFolders);
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const added = await app.inject({
      method: "POST",
      url: "/api/requests",
      payload: { kind: "movie", tmdbId: 438631 },
    });
    expect(added.json()).toMatchObject({ status: "already_exists" });

    const response = await app.inject({ method: "GET", url: "/api/library/requested" });
    expect(response.json().items[0]).toMatchObject({
      key: "movie:438631",
      addedBy: { id: "original-user", name: "Original" },
    });
    await app.close();
  });

  it("sends the selected Prowlarr movie torrent straight to qBittorrent", async () => {
    let qbittorrentAdd: URLSearchParams | undefined;
    const radarrReleaseSearches: string[] = [];
    let radarrGrab: Record<string, unknown> | undefined;
    let radarrUpdate: Record<string, unknown> | undefined;
    installFetch((url, init) => {
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([]);
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/add") {
        qbittorrentAdd = new URLSearchParams(String(init?.body));
        return new Response("Ok.", { status: 200 });
      }
      if (url.includes("/movie/lookup")) return jsonResponse([movieLookup]);
      if (url.endsWith("/api/v3/movie")) {
        if (init?.method === "POST") {
          return jsonResponse({ ...movieLookup, id: 7 });
        }
        return jsonResponse([]);
      }
      if (url.endsWith("/api/v3/movie/7") && (!init?.method || init.method === "GET")) {
        return jsonResponse({ ...movieLookup, id: 7, monitored: false });
      }
      if (url.endsWith("/api/v3/movie/7") && init?.method === "PUT") {
        radarrUpdate = readBody(init);
        return jsonResponse(radarrUpdate);
      }
      if (url.includes("/api/v3/release?movieId=7")) {
        radarrReleaseSearches.push(url);
        return jsonResponse([]);
      }
      if (url.endsWith("/api/v3/release") && init?.method === "POST") {
        radarrGrab = readBody(init);
        return jsonResponse({ id: 1 });
      }
      if (url.endsWith("/api/v1/indexer")) {
        return jsonResponse([{ id: 2, name: "YTS", enable: true }]);
      }
      if (url.includes("/api/v3/parse")) {
        return arrParseResponse(url, new URL(url).searchParams.get("title") ?? "");
      }
      if (url.includes("/api/v1/search")) {
        return jsonResponse([
          {
            guid: "dune-1080",
            title: "Dune.2021.1080p.BluRay.x264",
            size: 2_000_000_000,
            seeders: 84,
            leechers: 2,
            indexerId: 2,
            indexer: "YTS",
            protocol: "torrent",
            infoHash: "dune-info-hash",
            downloadUrl: "https://prowlarr.test/2/download?link=dune",
          },
        ]);
      }
      if (url.includes("/qualityprofile")) return jsonResponse(profiles);
      if (url.includes("/rootfolder")) return jsonResponse(rootFolders);
      throw new Error(`unexpected URL ${url}`);
    });

    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-test-key";
    const app = await buildAuthedServer(config);
    await app.inject({
      method: "POST",
      url: "/api/requests",
      payload: { kind: "movie", tmdbId: 438631 },
    });
    const list = await waitForCachedReleases(app, "/api/library/movies/7/releases");
    const release = flattenCachedReleases(list)[0] as { id: string; title: string };
    expect(release.title).toBe("Dune.2021.1080p.BluRay.x264");
    expect(list.progress).toMatchObject({ finished: 1, total: 1 });

    const response = await app.inject({
      method: "POST",
      url: "/api/library/movies/7/releases/grab",
      payload: { releaseId: release.id },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: "grabbed", title: release.title });
    expect(qbittorrentAdd?.get("urls")).toBe(
      "https://prowlarr.test/2/download?link=dune",
    );
    expect(qbittorrentAdd?.get("savepath")).toBe("/data/media/movies/Dune (2021)");
    expect(qbittorrentAdd?.get("category")).toBe("movies");
    const addedTags = qbittorrentAdd?.get("tags")?.split(",") ?? [];
    expect(addedTags.slice(0, 2)).toEqual(["churn-direct", "churn-movie-7"]);
    expect(addedTags[2]).toMatch(/^churn-user-[0-9a-f]{16}$/);
    expect(qbittorrentAdd?.get("contentLayout")).toBe("NoSubfolder");
    expect(radarrReleaseSearches).toHaveLength(0);
    expect(radarrGrab).toBeUndefined();
    expect(radarrUpdate).toBeUndefined();
    await app.close();
  });

  it("adds a series unmonitored, caches metadata and starts a background search", async () => {
    let posted: Record<string, unknown> | undefined;
    let grabbed: Record<string, unknown> | undefined;
    const requestedUrls: string[] = [];
    installFetch((url, init) => {
      requestedUrls.push(url);
      if (url.includes("/series/lookup")) return jsonResponse([seriesLookup]);
      if (url.endsWith("/api/v3/series")) {
        if (init?.method === "POST") {
          posted = readBody(init);
          return jsonResponse({ ...seriesLookup, id: 11 });
        }
        return jsonResponse([]);
      }
      if (url.endsWith("/api/v3/release") && init?.method === "POST") {
        grabbed = readBody(init);
        return jsonResponse({ id: 1 });
      }
      if (url.includes("/qualityprofile")) return jsonResponse(profiles);
      if (url.includes("/rootfolder")) return jsonResponse(rootFolders);
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "POST",
      url: "/api/requests",
      payload: {
        kind: "series",
        tvdbId: 371980,
        options: {
          qualityProfileId: 4,
          rootFolderPath: "/data/media/tv",
        },
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: "added",
      service: "sonarr",
      searching: true,
    });
    expect(posted).toMatchObject({
      qualityProfileId: 4,
      rootFolderPath: "/data/media/tv",
      monitored: false,
      seasons: [
        { seasonNumber: 0, monitored: false },
        { seasonNumber: 1, monitored: false },
      ],
      addOptions: { monitor: "none", searchForMissingEpisodes: false },
    });
    expect(grabbed).toBeUndefined();
    expect(requestedUrls.some((url) => url.includes("/api/v3/release"))).toBe(false);
    await app.close();
  });

  it("prefetches every regular season after a series is added", async () => {
    const searches: string[] = [];
    const multiSeasonLookup = {
      ...seriesLookup,
      seasons: [
        { seasonNumber: 0, monitored: false },
        { seasonNumber: 1, monitored: false },
        { seasonNumber: 2, monitored: false },
        { seasonNumber: 3, monitored: false },
      ],
    };
    installFetch((url, init) => {
      if (url.includes("/series/lookup")) return jsonResponse([multiSeasonLookup]);
      if (url.endsWith("/api/v3/series")) {
        if (init?.method === "POST") {
          // Sonarr can return the added series without its seasons; the lookup
          // entry still has them, and every season must be warmed.
          return jsonResponse({ ...multiSeasonLookup, id: 12, seasons: [] });
        }
        return jsonResponse([]);
      }
      if (url.includes("/qualityprofile")) return jsonResponse(profiles);
      if (url.includes("/rootfolder")) return jsonResponse(rootFolders);
      if (url.endsWith("/api/v1/indexer")) {
        return jsonResponse([{ id: 1, name: "EZTV", enable: true }]);
      }
      if (url.includes("/api/v1/search")) {
        searches.push(new URL(url).searchParams.get("query") ?? "");
        return jsonResponse([]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "POST",
      url: "/api/requests",
      payload: {
        kind: "series",
        tvdbId: 371980,
        options: {
          qualityProfileId: 4,
          rootFolderPath: "/data/media/tv",
        },
      },
    });
    expect(response.statusCode).toBe(200);

    for (let attempt = 0;
      attempt < 100 && new Set(searches).size < 3;
      attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    // Other tests can leave a background warm running; only assert that every
    // regular season was requested, not that no duplicate request occurred.
    expect([...new Set(searches)]).toEqual([
      "Severance S01",
      "Severance S02",
      "Severance S03",
    ]);
    await app.close();
  });

  it("is idempotent when the title is already in the library", async () => {
    const mock = installFetch((url, init) => {
      if (url.includes("/movie/lookup")) return jsonResponse([movieLookup]);
      if (url.endsWith("/api/v3/movie")) {
        if (init?.method === "POST") throw new Error("must not add a duplicate");
        return jsonResponse([{ ...movieLookup, id: 9 }]);
      }
      if (url.includes("/qualityprofile")) return jsonResponse(profiles);
      if (url.includes("/rootfolder")) return jsonResponse(rootFolders);
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "POST",
      url: "/api/requests",
      payload: { kind: "movie", tmdbId: 438631 },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: "already_exists",
      service: "radarr",
      title: "Dune",
      id: 9,
    });
    expect(mock).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/v3/movie"),
      expect.objectContaining({ method: "POST" }),
    );
    await app.close();
  });

  it("adds a movie resolved from an IMDb ID", async () => {
    let lookupUrl = "";
    let posted: Record<string, unknown> | undefined;
    installFetch((url, init) => {
      if (url.includes("/movie/lookup")) {
        lookupUrl = url;
        return jsonResponse([movieLookup]);
      }
      if (url.endsWith("/api/v3/movie")) {
        if (init?.method === "POST") {
          posted = readBody(init);
          return jsonResponse({ ...movieLookup, id: 7 });
        }
        return jsonResponse([]);
      }
      if (url.includes("/qualityprofile")) return jsonResponse(profiles);
      if (url.includes("/rootfolder")) return jsonResponse(rootFolders);
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "POST",
      url: "/api/requests",
      payload: { kind: "movie", imdbId: "tt1160419" },
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(lookupUrl).toContain("term=imdb%3Att1160419");
    expect(body).toMatchObject({
      status: "added",
      service: "radarr",
      title: "Dune",
      id: 7,
    });
    expect(posted).toMatchObject({ title: "Dune", tmdbId: 438631 });
    await app.close();
  });

  it("adds a series resolved from an IMDb ID", async () => {
    const lookup = { ...seriesLookup, imdbId: "tt11280740" };
    let lookupUrl = "";
    let posted: Record<string, unknown> | undefined;
    installFetch((url, init) => {
      if (url.includes("/series/lookup")) {
        lookupUrl = url;
        return jsonResponse([lookup]);
      }
      if (url.endsWith("/api/v3/series")) {
        if (init?.method === "POST") {
          posted = readBody(init);
          return jsonResponse({ ...lookup, id: 11 });
        }
        return jsonResponse([]);
      }
      if (url.includes("/qualityprofile")) return jsonResponse(profiles);
      if (url.includes("/rootfolder")) return jsonResponse(rootFolders);
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "POST",
      url: "/api/requests",
      payload: { kind: "series", imdbId: "tt11280740" },
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(lookupUrl).toContain("term=imdb%3Att11280740");
    expect(body).toMatchObject({ status: "added", service: "sonarr", id: 11 });
    expect(posted).toMatchObject({ tvdbId: 371980 });
    await app.close();
  });

  it("rejects invalid bodies, ids and unavailable options", async () => {
    installFetch((url) => {
      if (url.includes("/movie/lookup")) return jsonResponse([movieLookup]);
      if (url.endsWith("/api/v3/movie")) return jsonResponse([]);
      if (url.includes("/qualityprofile")) return jsonResponse(profiles);
      if (url.includes("/rootfolder")) return jsonResponse(rootFolders);
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const badKind = await app.inject({
      method: "POST",
      url: "/api/requests",
      payload: { kind: "book" },
    });
    expect(badKind.statusCode).toBe(400);
    expect(badKind.json().error.code).toBe("invalid_request");

    const badId = await app.inject({
      method: "POST",
      url: "/api/requests",
      payload: { kind: "movie", tmdbId: 0 },
    });
    expect(badId.statusCode).toBe(400);

    const badProfile = await app.inject({
      method: "POST",
      url: "/api/requests",
      payload: { kind: "movie", tmdbId: 438631, options: { qualityProfileId: 999 } },
    });
    expect(badProfile.statusCode).toBe(400);
    expect(badProfile.json().error.code).toBe("invalid_quality_profile");

    const badFolder = await app.inject({
      method: "POST",
      url: "/api/requests",
      payload: { kind: "movie", tmdbId: 438631, options: { rootFolderPath: "/nope" } },
    });
    expect(badFolder.statusCode).toBe(400);
    expect(badFolder.json().error.code).toBe("invalid_root_folder");
    await app.close();
  });

  it("surfaces arr validation messages", async () => {
    installFetch((url, init) => {
      if (url.includes("/movie/lookup")) return jsonResponse([movieLookup]);
      if (url.endsWith("/api/v3/movie")) {
        if (init?.method === "POST") {
          return jsonResponse([{ propertyName: "RootFolderPath", errorMessage: "Folder is not writable" }], 400);
        }
        return jsonResponse([]);
      }
      if (url.includes("/qualityprofile")) return jsonResponse(profiles);
      if (url.includes("/rootfolder")) return jsonResponse(rootFolders);
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "POST",
      url: "/api/requests",
      payload: { kind: "movie", tmdbId: 438631 },
    });

    expect(response.statusCode).toBe(502);
    expect(response.json().error.message).toContain("Folder is not writable");
    await app.close();
  });
});


describe("disk shares", () => {
  const GIGABYTE = 1024 ** 3;
  const TERABYTE = 1024 ** 4;

  async function startSessions(
    app: Awaited<ReturnType<typeof buildServer>>,
    profileName: string,
    jellyfinUserId: string,
  ) {
    const profile = app.sessionStore.createProfile({
      name: profileName,
      jellyfinUserId,
      initialPin: null,
    });
    const admin = app.sessionStore.create(
      { id: "admin-id", name: "Admin", isAdmin: true },
      "admin-token",
      { kind: "admin" },
    );
    const person = app.sessionStore.create(
      { id: jellyfinUserId, name: profileName, isAdmin: false },
      "profile-token",
      { kind: "profile", profileId: profile.id },
    );
    return {
      profile,
      admin: `churn_session=${admin.cookieValue}`,
      person: `churn_session=${person.cookieValue}`,
    };
  }

  it("rejects a grab that exceeds the person's share", async () => {
    const adds: URLSearchParams[] = [];
    const duneReleases = [
      {
        guid: "dune-big",
        title: "Dune.2021.1080p.BluRay.x264",
        size: 11 * GIGABYTE,
        seeders: 84,
        leechers: 2,
        indexerId: 2,
        indexer: "YTS",
        protocol: "torrent",
        infoHash: "dune-big-hash",
        downloadUrl: "https://prowlarr.test/2/download?link=big",
      },
      {
        guid: "dune-small",
        title: "Dune.2021.720p.BluRay.x264",
        size: 8 * GIGABYTE,
        seeders: 40,
        leechers: 1,
        indexerId: 2,
        indexer: "YTS",
        protocol: "torrent",
        infoHash: "dune-small-hash",
        downloadUrl: "https://prowlarr.test/2/download?link=small",
      },
    ];
    installFetch((url, init) => {
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([]);
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/add") {
        adds.push(new URLSearchParams(String(init?.body)));
        return new Response("Ok.", { status: 200 });
      }
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/api/v3/movie")) {
        return jsonResponse([
          {
            ...movieLookup,
            id: 7,
            statistics: { sizeOnDisk: 40 * GIGABYTE },
          },
        ]);
      }
      if (url.endsWith("/api/v3/movie/7")) {
        return jsonResponse({ ...movieLookup, id: 7 });
      }
      if (url.includes("/api/v3/diskspace")) {
        return jsonResponse([
          { path: "/data", totalSpace: TERABYTE, freeSpace: TERABYTE },
        ]);
      }
      if (url.endsWith("/api/v3/rootfolder")) {
        return jsonResponse(rootFolders);
      }
      if (url.endsWith("/api/v1/indexer")) {
        return jsonResponse([{ id: 2, name: "YTS", enable: true }]);
      }
      if (url.includes("/api/v3/parse")) {
        return arrParseResponse(url, new URL(url).searchParams.get("title") ?? "");
      }
      if (url.includes("/api/v1/search")) {
        return jsonResponse(duneReleases);
      }
      if (url.includes("/qualityprofile")) return jsonResponse(profiles);
      throw new Error(`unexpected URL ${url}`);
    });

    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-test-key";
    mkdirSync(config.stateDir, { recursive: true });
    writeFileSync(
      path.join(config.stateDir, "media-attribution.json"),
      JSON.stringify({
        version: 1,
        entries: [
          {
            key: "movie:tmdb:438631",
            addedBy: { id: "user-alex", name: "Alex" },
            addedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      }),
      "utf8",
    );

    const app = await buildServer(config);
    const { profile, admin, person } = await startSessions(
      app,
      "Alex",
      "user-alex",
    );
    for (const name of ["Blair", "Casey", "Devon"]) {
      app.sessionStore.createProfile({
        name,
        jellyfinUserId: `user-${name.toLowerCase()}`,
        initialPin: null,
      });
    }

    const enabled = await app.inject({
      method: "PUT",
      url: "/api/disk-share/settings",
      headers: { cookie: admin },
      payload: { enabled: true },
    });
    expect(enabled.statusCode).toBe(200);

    const limited = await app.inject({
      method: "PUT",
      url: `/api/disk-share/users/${profile.id}`,
      headers: { cookie: admin },
      payload: { limitBytes: 50 * GIGABYTE },
    });
    expect(limited.statusCode).toBe(200);

    const list = await waitForCachedReleasesAs(
      app,
      admin,
      "/api/library/movies/7/releases",
    );
    const releases = flattenCachedReleases(list) as Array<{
      id: string;
      title: string;
    }>;
    const big = releases.find(
      (release) => release.title === "Dune.2021.1080p.BluRay.x264",
    );
    const small = releases.find(
      (release) => release.title === "Dune.2021.720p.BluRay.x264",
    );
    if (!big || !small) {
      throw new Error(`missing Dune releases: ${JSON.stringify(releases)}`);
    }

    const rejected = await app.inject({
      method: "POST",
      url: "/api/library/movies/7/releases/grab",
      headers: { cookie: person },
      payload: { releaseId: big.id },
    });
    expect(rejected.statusCode).toBe(409);
    expect(rejected.json()).toMatchObject({
      error: { code: "disk_share_exceeded" },
    });
    expect(adds).toHaveLength(0);

    const allowed = await app.inject({
      method: "POST",
      url: "/api/library/movies/7/releases/grab",
      headers: { cookie: person },
      payload: { releaseId: small.id },
    });
    expect(allowed.statusCode).toBe(200);
    expect(adds).toHaveLength(1);
    const tags = adds[0]?.get("tags")?.split(",") ?? [];
    expect(tags.slice(0, 2)).toEqual(["churn-direct", "churn-movie-7"]);
    expect(tags[2]).toBe(mediaOwnerTag("user-alex"));
    await app.close();
  });

  it("guards and validates the delete suggestions route", async () => {
    installFetch((url) => {
      throw new Error(`unexpected URL ${url}`);
    });
    const app = await buildServer(makeConfig());
    const { person } = await startSessions(app, "Alex", "user-alex");
    const get = (query: string, cookie?: string) =>
      app.inject({
        method: "GET",
        url: `/api/disk-share/suggestions${query}`,
        ...(cookie ? { headers: { cookie } } : {}),
      });

    expect((await get("")).statusCode).toBe(401);
    for (const query of ["?service=plex&id=1", "?service=radarr", "?id=1", "?service=radarr&id=0"]) {
      expect((await get(query, person)).statusCode).toBe(400);
    }
    const ok = await get("?service=radarr&id=7", person);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ state: "ok", items: [] });
    await app.close();
  });

  it("records the grabber as owner of an unclaimed title", async () => {
    installFetch((url) => {
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([]);
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/add") {
        return new Response("Ok.", { status: 200 });
      }
      if (url.endsWith("/api/v3/movie/7")) {
        return jsonResponse({ ...movieLookup, id: 7 });
      }
      if (url.endsWith("/api/v1/indexer")) {
        return jsonResponse([{ id: 2, name: "YTS", enable: true }]);
      }
      if (url.includes("/api/v3/parse")) {
        return arrParseResponse(url, new URL(url).searchParams.get("title") ?? "");
      }
      if (url.includes("/api/v1/search")) {
        return jsonResponse([
          {
            guid: "dune-small",
            title: "Dune.2021.720p.BluRay.x264",
            size: 8 * GIGABYTE,
            seeders: 40,
            leechers: 1,
            indexerId: 2,
            indexer: "YTS",
            protocol: "torrent",
            infoHash: "dune-small-hash",
            downloadUrl: "https://prowlarr.test/2/download?link=small",
          },
        ]);
      }
      if (url.includes("/qualityprofile")) return jsonResponse(profiles);
      throw new Error(`unexpected URL ${url}`);
    });

    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-test-key";
    const app = await buildServer(config);
    const { admin, person } = await startSessions(app, "Alex", "user-alex");

    const list = await waitForCachedReleasesAs(
      app,
      admin,
      "/api/library/movies/7/releases",
    );
    const releases = flattenCachedReleases(list) as Array<{
      id: string;
      title: string;
    }>;
    const release = releases.find(
      (candidate) => candidate.title === "Dune.2021.720p.BluRay.x264",
    );
    if (!release) {
      throw new Error(`missing Dune release: ${JSON.stringify(releases)}`);
    }

    const grabbed = await app.inject({
      method: "POST",
      url: "/api/library/movies/7/releases/grab",
      headers: { cookie: person },
      payload: { releaseId: release.id },
    });
    expect(grabbed.statusCode).toBe(200);

    const stored = JSON.parse(
      readFileSync(
        path.join(config.stateDir, "media-attribution.json"),
        "utf8",
      ),
    ) as { entries: Array<{ key: string; addedBy: { id: string; name: string } }> };
    expect(stored.entries).toContainEqual(
      expect.objectContaining({
        key: "movie:tmdb:438631",
        addedBy: { id: "user-alex", name: "Alex" },
      }),
    );
    await app.close();
  });

  it("lets only admins change disk share limits", async () => {
    installFetch((url) => {
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([]);
      }
      if (url.endsWith("/api/v3/diskspace")) {
        return jsonResponse([
          { path: "/data", totalSpace: TERABYTE, freeSpace: TERABYTE },
        ]);
      }
      if (url.endsWith("/api/v3/rootfolder")) {
        return jsonResponse([{ id: 1, path: "/data/media", accessible: true }]);
      }
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/api/v3/movie")) {
        return jsonResponse([]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-test-key";
    const app = await buildServer(config);
    const { profile, admin, person } = await startSessions(
      app,
      "Alex",
      "user-alex",
    );

    const enabled = await app.inject({
      method: "PUT",
      url: "/api/disk-share/settings",
      headers: { cookie: admin },
      payload: { enabled: true },
    });
    expect(enabled.json()).toEqual({ enabled: true });

    const own = await app.inject({
      method: "GET",
      url: "/api/disk-share",
      headers: { cookie: person },
    });
    expect(own.json()).toMatchObject({
      enabled: true,
      state: "ok",
      limitBytes: TERABYTE,
      usedBytes: 0,
    });

    const adminView = await app.inject({
      method: "GET",
      url: "/api/disk-share",
      headers: { cookie: admin },
    });
    expect(adminView.json()).toMatchObject({ limitBytes: null, nearLimit: false });

    const forbidden = await app.inject({
      method: "GET",
      url: "/api/disk-share/admin",
      headers: { cookie: person },
    });
    expect(forbidden.statusCode).toBe(403);

    const badSwitch = await app.inject({
      method: "PUT",
      url: "/api/disk-share/settings",
      headers: { cookie: admin },
      payload: { enabled: "yes" },
    });
    expect(badSwitch.statusCode).toBe(400);

    const badLimit = await app.inject({
      method: "PUT",
      url: `/api/disk-share/users/${profile.id}`,
      headers: { cookie: admin },
      payload: { limitBytes: -1 },
    });
    expect(badLimit.statusCode).toBe(400);

    const custom = await app.inject({
      method: "PUT",
      url: `/api/disk-share/users/${profile.id}`,
      headers: { cookie: admin },
      payload: { limitBytes: 50 * GIGABYTE },
    });
    expect(custom.json()).toEqual({
      profileId: profile.id,
      limitBytes: 50 * GIGABYTE,
    });

    const withOverride = await app.inject({
      method: "GET",
      url: "/api/disk-share/admin",
      headers: { cookie: admin },
    });
    expect(withOverride.json()).toMatchObject({
      enabled: true,
      state: "ok",
      totalBytes: TERABYTE,
      equalShareBytes: TERABYTE,
      users: [
        {
          profileId: profile.id,
          customLimit: true,
          limitBytes: 50 * GIGABYTE,
        },
      ],
    });

    const cleared = await app.inject({
      method: "PUT",
      url: `/api/disk-share/users/${profile.id}`,
      headers: { cookie: admin },
      payload: { limitBytes: null },
    });
    expect(cleared.json()).toEqual({ profileId: profile.id, limitBytes: null });

    const withoutOverride = await app.inject({
      method: "GET",
      url: "/api/disk-share/admin",
      headers: { cookie: admin },
    });
    expect(withoutOverride.json()).toMatchObject({
      users: [
        {
          profileId: profile.id,
          customLimit: false,
          limitBytes: TERABYTE,
        },
      ],
    });
    await app.close();
  });
});

describe("activity", () => {
  it("aggregates active qBittorrent downloads using the local catalog", async () => {
    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-test-key";
    installFetch((url, init) => {
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series")) {
        return jsonResponse([
          {
            id: 42,
            title: "Example Show",
            year: 2024,
            tvdbId: 1234,
            network: "Example TV",
            images: [{ coverType: "poster", url: "/MediaCoverProxy/abc/poster.jpg", remoteUrl: "https://image.tmdb.org/t/p/original/abc-poster.jpg" }],
          },
        ]);
      }
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie")) {
        return jsonResponse([
          {
            id: 7,
            title: "Example Movie",
            year: 2022,
            tmdbId: 9876,
            images: [{ coverType: "poster", url: "/MediaCoverProxy/def/poster.jpg", remoteUrl: "https://image.tmdb.org/t/p/original/def-poster.jpg" }],
          },
        ]);
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        expect(init?.headers).toMatchObject({ authorization: "Bearer qbt-test-key" });
        return jsonResponse([
          {
            hash: "show-hash",
            name: "Example.Show.S01.1080p",
            category: "tv",
            progress: 0.75,
            size: 1000,
            amount_left: 250,
            dlspeed: 100,
            eta: 60,
            state: "downloading",
          },
          {
            hash: "movie-hash",
            name: "Example.Movie.2022.1080p",
            category: "movies",
            progress: 0.1,
            size: 2000,
            amount_left: 1800,
            state: "queuedDL",
          },
        ]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({ method: "GET", url: "/api/activity" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.services).toMatchObject([
      { id: "qbittorrent", state: "ok", count: 2 },
    ]);
    expect(body.total).toBe(2);
    expect(body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "series:1234",
          service: "sonarr",
          kind: "series",
          title: "Example Show",
          progress: 75,
          queueCount: 1,
          seasons: [1],
          downloadClients: ["qBittorrent"],
          protocols: ["torrent"],
        }),
        expect.objectContaining({
          key: "movie:9876",
          service: "radarr",
          kind: "movie",
          title: "Example Movie",
          status: "queued",
          progress: 10,
        }),
      ]),
    );
    await app.close();
  });

  it("reports qBittorrent failures without hiding the response", async () => {
    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-test-key";
    installFetch((url) => {
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series")) {
        return jsonResponse([]);
      }
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie")) {
        return jsonResponse([]);
      }
      if (url.includes("qbittorrent.test")) {
        throw new Error("connection refused");
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({ method: "GET", url: "/api/activity" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.services[0]).toMatchObject({
      id: "qbittorrent",
      state: "unreachable",
    });
    expect(body.items).toEqual([]);
    await app.close();
  });

  it("reports an unconfigured download client without calling upstream", async () => {
    const mock = installFetch(() => {
      throw new Error("fetch should not be called");
    });

    const app = await buildAuthedServer(
      makeConfig({
        sonarr: { id: "sonarr", name: "Sonarr", url: "http://sonarr.test:8989", apiKey: undefined },
        radarr: { id: "radarr", name: "Radarr", url: "http://radarr.test:7878", apiKey: undefined },
      }),
    );
    const response = await app.inject({ method: "GET", url: "/api/activity" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.services[0]).toMatchObject({
      id: "qbittorrent",
      state: "unconfigured",
    });
    expect(mock).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("show detail", () => {
  const jellyfinConfig = makeConfig({
    jellyfin: {
      id: "jellyfin",
      name: "Jellyfin",
      url: "http://jellyfin.test:8096",
      apiKey: "jellyfin-key",
    },
  });

  it("unions Jellyfin episodes with Sonarr downloads", async () => {
    installFetch((url) => {
      if (url.includes("jellyfin.test") && url.includes("/Items/series-1?")) {
        return jsonResponse({
          Id: "series-1",
          Name: "Example Show",
          Type: "Series",
          ProductionYear: 2024,
          ProviderIds: { Tvdb: "1234" },
          ImageTags: { Primary: "poster-tag" },
        });
      }
      if (url.includes("jellyfin.test") && url.includes("/Shows/series-1/Seasons")) {
        return jsonResponse({
          Items: [{ Id: "season-1", Name: "Season 1", IndexNumber: 1 }],
        });
      }
      if (url.includes("jellyfin.test") && url.includes("/Shows/series-1/Episodes")) {
        return jsonResponse({
          Items: [
            {
              Id: "episode-1",
              Name: "Pilot",
              ParentIndexNumber: 1,
              IndexNumber: 1,
            },
          ],
        });
      }
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series")) {
        return jsonResponse([
          {
            id: 42,
            title: "Example Show",
            year: 2024,
            tvdbId: 1234,
            network: "Example TV",
            images: [{ coverType: "poster", url: "/MediaCoverProxy/abc/poster.jpg", remoteUrl: "https://image.tmdb.org/t/p/original/abc-poster.jpg" }],
          },
        ]);
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/episode?seriesId=42")) {
        return jsonResponse([
          {
            id: 501,
            seriesId: 42,
            seasonNumber: 1,
            episodeNumber: 2,
            title: "Second",
            airDateUtc: "2024-01-02T00:00:00Z",
            hasFile: false,
            monitored: true,
          },
        ]);
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([
          {
            hash: "episode-hash",
            name: "Example.Show.S01E02.1080p",
            category: "tv",
            progress: 0.8,
            size: 1000,
            amount_left: 200,
            dlspeed: 100,
            eta: 30,
            state: "downloading",
          },
        ]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const config = jellyfinConfig;
    config.qbittorrent.apiKey = "qbt-test-key";
    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "GET",
      url: "/api/library/shows/jellyfin/series-1",
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body).toMatchObject({
      source: "jellyfin",
      state: "ok",
      series: { title: "Example Show", tvdbId: 1234 },
      sonarrId: 42,
      defaultSeason: 1,
    });
    expect(body.episodes).toHaveLength(2);
    expect(body.episodes[0]).toMatchObject({
      key: "s01e01",
      availability: "jellyfin",
      title: "Pilot",
    });
    expect(body.episodes[1]).toMatchObject({
      key: "s01e02",
      availability: "missing",
      download: { status: "downloading", progress: 80 },
    });
    await app.close();
  });

  it("hides finished direct downloads from live downloads once Jellyfin has the episodes", async () => {
    installFetch((url) => {
      if (url.includes("jellyfin.test") && url.includes("/Items/series-1?")) {
        return jsonResponse({
          Id: "series-1",
          Name: "Parks and Recreation",
          Type: "Series",
          ProductionYear: 2009,
          ProviderIds: { Tvdb: "85998" },
        });
      }
      if (url.includes("jellyfin.test") && url.includes("/Shows/series-1/Seasons")) {
        return jsonResponse({
          Items: [{ Id: "season-2", Name: "Season 2", IndexNumber: 2 }],
        });
      }
      if (url.includes("jellyfin.test") && url.includes("/Shows/series-1/Episodes")) {
        return jsonResponse({
          Items: [
            { Id: "episode-1", Name: "Pawnee Zoo", ParentIndexNumber: 2, IndexNumber: 1 },
            { Id: "episode-2", Name: "The Stakeout", ParentIndexNumber: 2, IndexNumber: 2 },
          ],
        });
      }
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series")) {
        return jsonResponse([
          {
            id: 42,
            title: "Parks and Recreation",
            year: 2009,
            tvdbId: 85998,
            images: [],
          },
        ]);
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/episode?seriesId=42")) {
        return jsonResponse([]);
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([
          {
            hash: "direct-season-hash",
            name: "Parks.and.Recreation.S02.1080p",
            category: "tv",
            tags: "churn-direct",
            progress: 1,
            size: 10_000,
            amount_left: 0,
            state: "uploading",
            completion_on: Math.floor(Date.now() / 1_000) - 5,
          },
        ]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const config = jellyfinConfig;
    config.qbittorrent.apiKey = "qbt-test-key";
    const app = await buildAuthedServer(config);

    const detail = await app.inject({
      method: "GET",
      url: "/api/library/shows/jellyfin/series-1",
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().episodes).toMatchObject([
      { key: "s02e01", availability: "jellyfin" },
      { key: "s02e02", availability: "jellyfin" },
    ]);
    expect(detail.json().episodes[0].download).toBeUndefined();

    const live = await app.inject({
      method: "GET",
      url: "/api/library/shows/jellyfin/series-1/downloads",
    });
    expect(live.statusCode).toBe(200);
    expect(live.json()).toMatchObject({ ready: true, downloads: {} });
    await app.close();
  });

  it("returns 404 for a missing Jellyfin show", async () => {
    installFetch(() => jsonResponse({ error: "not found" }, 400));

    const app = await buildAuthedServer(jellyfinConfig);
    const response = await app.inject({
      method: "GET",
      url: "/api/library/shows/jellyfin/missing-show",
    });

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe("show_not_found");
    await app.close();
  });

  it("requests a Jellyfin scan when a series has no indexed episodes", async () => {
    const fetchMock = installFetch((url) => {
      if (url.includes("jellyfin.test") && url.includes("/Items/series-empty?")) {
        return jsonResponse({
          Id: "series-empty",
          Name: "Empty Show",
          Type: "Series",
          ProductionYear: 2024,
          ProviderIds: {},
        });
      }
      if (url.includes("jellyfin.test") && url.includes("/Shows/series-empty/Seasons")) {
        return jsonResponse({ Items: [] });
      }
      if (url.includes("jellyfin.test") && url.includes("/Shows/series-empty/Episodes")) {
        return jsonResponse({ Items: [] });
      }
      if (url.includes("jellyfin.test") && url.includes("/Library/Refresh")) {
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(jellyfinConfig);
    const response = await app.inject({
      method: "GET",
      url: "/api/library/shows/jellyfin/series-empty",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      source: "jellyfin",
      state: "ok",
      scanning: true,
      seasons: [],
      episodes: [],
    });
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).includes("/Library/Refresh")),
    ).toBe(true);

    // The page polls while the scan runs; do not start another scan each time.
    await app.inject({
      method: "GET",
      url: "/api/library/shows/jellyfin/series-empty",
    });
    const refreshes = fetchMock.mock.calls.filter(([input]) =>
      String(input).includes("/Library/Refresh"),
    );
    expect(refreshes).toHaveLength(1);
    await app.close();
  });

  it("shows a qBittorrent download Sonarr never queued", async () => {
    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-key";
    installFetch((url) => {
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series/42")) {
        return jsonResponse({
          id: 42,
          title: "Example Show",
          year: 2024,
          tvdbId: 1234,
          images: [],
        });
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/episode?seriesId=42")) {
        return jsonResponse([
          {
            id: 501,
            seriesId: 42,
            seasonNumber: 1,
            episodeNumber: 1,
            title: "First",
            airDateUtc: "2024-01-01T00:00:00Z",
            hasFile: false,
          },
          {
            id: 502,
            seriesId: 42,
            seasonNumber: 1,
            episodeNumber: 2,
            title: "Second",
            airDateUtc: "2024-01-02T00:00:00Z",
            hasFile: false,
          },
        ]);
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/queue")) {
        return jsonResponse({ records: [] });
      }
      if (url.endsWith("/api/v2/torrents/info")) {
        return jsonResponse([
          {
            hash: "44dbb26758b4ed17be93003f86c03461afbe2d8c",
            name: "Example.Show.S01.1080p.BluRay.x265-KONTRAST",
            progress: 0.42,
            state: "downloading",
            size: 10_000,
            eta: 120,
          },
        ]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "GET",
      url: "/api/library/shows/sonarr/42",
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.episodes).toHaveLength(2);
    for (const episode of body.episodes) {
      expect(episode.download).toMatchObject({
        status: "downloading",
        progress: 42,
        downloadClient: "qBittorrent",
        protocol: "torrent",
        untracked: true,
        quality: "1080p",
        timeLeft: "00:02:00",
      });
    }
    expect(body.seasons[0]).toMatchObject({ downloadingCount: 2 });
    await app.close();
  });

  it("serves fast per-episode downloads once the show detail has cached identities", async () => {
    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-key";
    installFetch((url) => {
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series/42")) {
        return jsonResponse({
          id: 42,
          title: "Example Show",
          year: 2024,
          tvdbId: 1234,
          images: [],
        });
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/episode?seriesId=42")) {
        return jsonResponse([
          {
            id: 501,
            seriesId: 42,
            seasonNumber: 1,
            episodeNumber: 1,
            title: "First",
            airDateUtc: "2024-01-01T00:00:00Z",
            hasFile: false,
          },
          {
            id: 502,
            seriesId: 42,
            seasonNumber: 1,
            episodeNumber: 2,
            title: "Second",
            airDateUtc: "2024-01-02T00:00:00Z",
            hasFile: false,
          },
        ]);
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/queue")) {
        return jsonResponse({ records: [] });
      }
      if (url.endsWith("/api/v2/torrents/info")) {
        return jsonResponse([
          {
            hash: "44dbb26758b4ed17be93003f86c03461afbe2d8c",
            name: "Example.Show.S01.1080p.BluRay.x265-KONTRAST",
            progress: 0.42,
            state: "downloading",
            size: 10_000,
            amount_left: 5_800,
            dlspeed: 1_200_000,
            eta: 120,
            num_seeds: 12,
            num_complete: 48,
          },
        ]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const cold = await app.inject({
      method: "GET",
      url: "/api/library/shows/sonarr/42/downloads",
    });
    expect(cold.json()).toMatchObject({ ready: false, downloads: {} });

    const detail = await app.inject({
      method: "GET",
      url: "/api/library/shows/sonarr/42",
    });
    expect(detail.statusCode).toBe(200);

    const live = await app.inject({
      method: "GET",
      url: "/api/library/shows/sonarr/42/downloads",
    });
    const body = live.json();

    expect(live.statusCode).toBe(200);
    expect(body.ready).toBe(true);
    expect(body.downloads).toMatchObject({
      s01e01: {
        status: "downloading",
        progress: 42,
        sizeBytes: 10_000,
        sizeLeftBytes: 5_800,
        downloadSpeedBytes: 1_200_000,
        connectedSeeders: 12,
        swarmSeeders: 48,
      },
      s01e02: { progress: 42 },
    });
    await app.close();
  });

  it("asks Sonarr to scan a completed qBittorrent download it lost", async () => {
    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-key";
    const commands: Array<Record<string, unknown>> = [];
    installFetch((url, init) => {
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series/43")) {
        return jsonResponse({
          id: 43,
          title: "Example Show",
          year: 2024,
          tvdbId: 5678,
          images: [],
        });
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/episode?seriesId=43")) {
        return jsonResponse([
          {
            id: 601,
            seriesId: 43,
            seasonNumber: 1,
            episodeNumber: 1,
            title: "First",
            airDateUtc: "2024-01-01T00:00:00Z",
            hasFile: false,
          },
          {
            id: 602,
            seriesId: 43,
            seasonNumber: 1,
            episodeNumber: 2,
            title: "Second",
            airDateUtc: "2024-01-02T00:00:00Z",
            hasFile: false,
          },
        ]);
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/queue")) {
        return jsonResponse({ records: [] });
      }
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/command")) {
        commands.push(readBody(init));
        return jsonResponse({ id: 99 });
      }
      if (url.endsWith("/api/v2/torrents/info")) {
        return jsonResponse([
          {
            hash: "44dbb26758b4ed17be93003f86c03461afbe2d8c",
            name: "Example.Show.S01.1080p.BluRay.x265-KONTRAST",
            progress: 1,
            state: "stalledUP",
            size: 10_000,
            content_path: "/data/Example.Show.S01.1080p.BluRay.x265-KONTRAST",
          },
        ]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "GET",
      url: "/api/library/shows/sonarr/43",
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(commands).toEqual([
      {
        name: "DownloadedEpisodesScan",
        path: "/data/Example.Show.S01.1080p.BluRay.x265-KONTRAST",
        importMode: "auto",
      },
    ]);
    for (const episode of body.episodes) {
      expect(episode.download).toMatchObject({
        status: "importing",
        progress: 100,
        untracked: true,
        statusMessages: [expect.stringContaining("asked Sonarr to import it")],
      });
    }

    // Polling the page while Sonarr imports must not queue the scan again.
    await app.inject({ method: "GET", url: "/api/library/shows/sonarr/43" });
    expect(commands).toHaveLength(1);
    await app.close();
  });

  it("builds a Sonarr-only show with season-pack downloads", async () => {
    installFetch((url) => {
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series/42")) {
        return jsonResponse({
          id: 42,
          title: "Example Show",
          year: 2024,
          tvdbId: 1234,
          images: [{ coverType: "poster", url: "/MediaCoverProxy/abc/poster.jpg", remoteUrl: "https://image.tmdb.org/t/p/original/abc-poster.jpg" }],
        });
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/episode?seriesId=42")) {
        return jsonResponse([
          {
            id: 501,
            seriesId: 42,
            seasonNumber: 1,
            episodeNumber: 1,
            title: "First",
            airDateUtc: "2024-01-01T00:00:00Z",
            hasFile: false,
          },
          {
            id: 502,
            seriesId: 42,
            seasonNumber: 1,
            episodeNumber: 2,
            title: "Second",
            airDateUtc: "2024-01-02T00:00:00Z",
            hasFile: false,
          },
        ]);
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([
          {
            hash: "season-hash",
            name: "Example.Show.S01.1080p",
            category: "tv",
            progress: 0.5,
            size: 1000,
            amount_left: 500,
            state: "downloading",
          },
        ]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-test-key";
    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "GET",
      url: "/api/library/shows/sonarr/42",
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body).toMatchObject({
      source: "sonarr",
      state: "ok",
      series: { title: "Example Show" },
      sonarrId: 42,
      defaultSeason: 1,
    });
    expect(body.episodes).toHaveLength(2);
    expect(body.episodes.every((episode: { download?: { seasonPack?: boolean } }) =>
      episode.download?.seasonPack === true,
    )).toBe(true);
    await app.close();
  });
});

describe("show watch state", () => {
  const jellyfinConfig = makeConfig({
    jellyfin: {
      id: "jellyfin",
      name: "Jellyfin",
      url: "http://jellyfin.test:8096",
      apiKey: "jellyfin-key",
    },
  });

  it("asks Jellyfin for the signed-in user's episode watch state", async () => {
    let episodeUrl = "";
    installFetch((url) => {
      if (url.includes("jellyfin.test") && url.includes("/Items/series-1?")) {
        return jsonResponse({
          Id: "series-1",
          Name: "Parks and Recreation",
          Type: "Series",
          ProviderIds: { Tvdb: "8592" },
        });
      }
      if (url.includes("jellyfin.test") && url.includes("/Shows/series-1/Seasons")) {
        return jsonResponse({ Items: [{ Id: "season-1", IndexNumber: 1 }] });
      }
      if (url.includes("jellyfin.test") && url.includes("/Shows/series-1/Episodes")) {
        episodeUrl = url;
        return jsonResponse({
          Items: [
            {
              Id: "episode-1",
              Name: "Pilot",
              ParentIndexNumber: 1,
              IndexNumber: 1,
              RunTimeTicks: 12_955_442_500,
              UserData: {
                Played: true,
                PlayCount: 7,
                PlaybackPositionTicks: 0,
                LastPlayedDate: "2026-11-05T19:34:30.4345474Z",
              },
            },
            {
              Id: "episode-6",
              Name: "Rock Show",
              ParentIndexNumber: 1,
              IndexNumber: 6,
              RunTimeTicks: 16_096_080_000,
              UserData: {
                Played: false,
                PlaybackPositionTicks: 2_031_460_790,
                PlayedPercentage: 12.62,
                LastPlayedDate: "2026-11-05T02:38:38.8752016Z",
              },
            },
          ],
        });
      }
      // Sonarr is not configured with an API key here, so no other upstream
      // calls are expected.
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(jellyfinConfig);
    const response = await app.inject({
      method: "GET",
      url: "/api/library/shows/jellyfin/series-1",
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    // The session's Jellyfin user id, so the response carries UserData.
    expect(new URL(episodeUrl).searchParams.get("userId")).toBe("test-user");
    expect(body.episodes).toMatchObject([
      { key: "s01e01", played: true, lastPlayedDate: "2026-11-05T19:34:30.4345474Z" },
      {
        key: "s01e06",
        progressPercent: 12.6,
        lastPlayedDate: "2026-11-05T02:38:38.8752016Z",
      },
    ]);
    expect(body.episodes[0].progressPercent).toBeUndefined();
    expect(body.episodes[1].played).toBeUndefined();
    await app.close();
  });
});

describe("movie detail", () => {
  it("matches a Jellyfin movie to Radarr by TMDB id", async () => {
    installFetch((url) => {
      if (url.includes("jellyfin.test") && url.includes("/Items/jellyfin-movie")) {
        return jsonResponse({
          Id: "jellyfin-movie",
          Name: "Dune",
          Type: "Movie",
          ProductionYear: 2021,
          CommunityRating: 8.1,
          ProviderIds: { Tmdb: "438631" },
          ImageTags: { Primary: "tag-1" },
        });
      }
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie")) {
        return jsonResponse([{ ...movieLookup, id: 7 }]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(
      makeConfig({
        jellyfin: {
          id: "jellyfin",
          name: "Jellyfin",
          url: "http://jellyfin.test:8096",
          apiKey: "jellyfin-key",
        },
      }),
    );
    const response = await app.inject({
      method: "GET",
      url: "/api/library/movies/jellyfin/jellyfin-movie",
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body).toMatchObject({
      source: "jellyfin",
      state: "ok",
      jellyfinId: "jellyfin-movie",
      radarrId: 7,
      movie: {
        title: "Dune",
        year: 2021,
        tmdbId: 438631,
      },
    });
    expect(body.movie.imageUrl).toContain("/api/library/images/jellyfin-movie");
    await app.close();
  });

  it("surfaces a failed Prowlarr search instead of retrying on every poll", async () => {
    let releaseSearches = 0;
    installFetch((url) => {
      if (url.endsWith("/api/v3/movie/7")) {
        return jsonResponse({ ...movieLookup, id: 7 });
      }
      if (url.endsWith("/api/v3/indexer")) {
        return jsonResponse([{ id: 1, name: "EZTV (Prowlarr)" }]);
      }
      if (url.endsWith("/api/v1/indexer")) {
        return jsonResponse([{ id: 1, name: "EZTV", enable: true }]);
      }
      if (url.includes("/api/v1/search")) {
        releaseSearches += 1;
        return jsonResponse({ message: "indexer down" }, 500);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const failed = await waitForCachedReleases(app, "/api/library/movies/7/releases");
    expect(failed.state).toBe("error");
    expect(failed.detail).toContain("indexer down");
    expect(releaseSearches).toBe(1);

    await app.inject({ method: "GET", url: "/api/library/movies/7/releases" });
    await app.inject({ method: "GET", url: "/api/library/movies/7/releases" });
    expect(releaseSearches).toBe(1);
    await app.close();
  });

  it("returns a Radarr-backed movie by id", async () => {
    installFetch((url) => {
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie/7")) {
        return jsonResponse({ ...movieLookup, id: 7 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "GET",
      url: "/api/library/movies/radarr/7",
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body).toMatchObject({
      source: "radarr",
      state: "ok",
      radarrId: 7,
      movie: { title: "Dune", year: 2021, tmdbId: 438631 },
    });
    await app.close();
  });

  it("shows an active qBittorrent download on the movie", async () => {
    const config = makeConfig();
    config.qbittorrent.apiKey = "qbittorrent-key";
    installFetch((url) => {
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie/7")) {
        return jsonResponse({ ...movieLookup, id: 7 });
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([
          {
            hash: "dune-hash",
            name: "Dune.2021.1080p.BluRay.x264",
            category: "movies",
            progress: 0.42,
            size: 2_000_000_000,
            dlspeed: 8_000_000,
            eta: 120,
            state: "downloading",
          },
        ]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "GET",
      url: "/api/library/movies/radarr/7",
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.download).toMatchObject({
      kind: "movie",
      title: "Dune",
      status: "downloading",
      progress: 42,
      quality: "1080p",
      queueCount: 1,
    });
    await app.close();
  });

  it("serves a fast movie download once the detail route has cached its identity", async () => {
    const config = makeConfig();
    config.qbittorrent.apiKey = "qbittorrent-key";
    installFetch((url) => {
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie/7")) {
        return jsonResponse({ ...movieLookup, id: 7 });
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([
          {
            hash: "dune-hash",
            name: "Dune.2021.1080p.BluRay.x264",
            category: "movies",
            progress: 0.42,
            size: 2_000_000_000,
            amount_left: 1_160_000_000,
            dlspeed: 8_000_000,
            eta: 120,
            num_seeds: 14,
            num_complete: 220,
            state: "downloading",
          },
        ]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const coldResponse = await app.inject({
      method: "GET",
      url: "/api/library/movies/radarr/7/download",
    });
    expect(coldResponse.json()).toMatchObject({ ready: false });

    const detail = await app.inject({
      method: "GET",
      url: "/api/library/movies/radarr/7",
    });
    expect(detail.statusCode).toBe(200);

    const live = await app.inject({
      method: "GET",
      url: "/api/library/movies/radarr/7/download",
    });
    const body = live.json();

    expect(live.statusCode).toBe(200);
    expect(body).toMatchObject({
      ready: true,
      download: {
        title: "Dune",
        status: "downloading",
        progress: 42,
        sizeBytes: 2_000_000_000,
        downloadSpeedBytes: 8_000_000,
        connectedSeeders: 14,
        swarmSeeders: 220,
      },
    });
    await app.close();
  });

  it("keeps a finished radarr download importing until Jellyfin lists the movie", async () => {
    const config = makeConfig();
    config.qbittorrent.apiKey = "qbittorrent-key";
    config.services.jellyfin.apiKey = "jellyfin-key";
    installFetch((url) => {
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie/7")) {
        return jsonResponse({ ...movieLookup, id: 7, hasFile: false });
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([
          {
            hash: "dune-hash",
            name: "Dune.2021.1080p.BluRay.x264",
            category: "movies",
            tags: "churn-direct, churn-movie-7",
            progress: 1,
            size: 2_000_000_000,
            amount_left: 0,
            dlspeed: 0,
            eta: 8_640_000,
            state: "pausedUP",
          },
        ]);
      }
      if (url.includes("jellyfin.test") && url.includes("/Items?")) {
        return jsonResponse({ Items: [] });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "GET",
      url: "/api/library/movies/radarr/7",
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.jellyfinId).toBeUndefined();
    expect(body.download).toMatchObject({ kind: "movie", status: "importing", progress: 100 });
    await app.close();
  });

  it("drops the finished radarr download once Jellyfin indexes the movie", async () => {
    const config = makeConfig();
    config.qbittorrent.apiKey = "qbittorrent-key";
    config.services.jellyfin.apiKey = "jellyfin-key";
    installFetch((url) => {
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie/7")) {
        return jsonResponse({ ...movieLookup, id: 7, hasFile: false });
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([
          {
            hash: "dune-hash",
            name: "Dune.2021.1080p.BluRay.x264",
            category: "movies",
            tags: "churn-direct, churn-movie-7",
            progress: 1,
            size: 2_000_000_000,
            amount_left: 0,
            dlspeed: 0,
            eta: 8_640_000,
            state: "pausedUP",
          },
        ]);
      }
      if (url.includes("jellyfin.test") && url.includes("/Items?")) {
        return jsonResponse({
          Items: [{ Id: "jf-movie", Name: "Dune", Type: "Movie", ProviderIds: { Tmdb: "438631" } }],
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "GET",
      url: "/api/library/movies/radarr/7",
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.jellyfinId).toBe("jf-movie");
    expect(body.download).toBeUndefined();
    await app.close();
  });

  it("serves and cancels a tagged hash-named movie download", async () => {
    const config = makeConfig();
    config.qbittorrent.apiKey = "qbittorrent-key";
    let deletedBody: string | undefined;
    installFetch((url, init) => {
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie/7")) {
        return jsonResponse({ ...movieLookup, id: 7 });
      }
      if (url.includes("radarr.test") && url.includes("/api/v3/queue?")) {
        return jsonResponse({ records: [] });
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([
          {
            hash: "dead-hash",
            name: "0c844bcadda6d636501067091afb86d85c969bde",
            category: "movies",
            tags: "churn-direct,churn-movie-7",
            state: "metaDL",
            has_metadata: false,
            added_on: Math.floor(Date.now() / 1_000) - 10,
            progress: 0,
            size: 0,
            amount_left: 0,
            num_seeds: 0,
            num_complete: 0,
            dlspeed: 0,
            eta: 8_640_000,
          },
        ]);
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/delete") {
        deletedBody = typeof init?.body === "string" ? init.body : undefined;
        return new Response(null, { status: 200 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const detail = await app.inject({
      method: "GET",
      url: "/api/library/movies/radarr/7",
    });
    expect(detail.statusCode).toBe(200);

    const live = await app.inject({
      method: "GET",
      url: "/api/library/movies/radarr/7/download",
    });
    expect(live.json()).toMatchObject({
      ready: true,
      download: {
        movieId: 7,
        title: "Dune",
        status: "warning",
        progress: 0,
        statusMessages: [expect.stringContaining("has not received torrent metadata")],
      },
    });

    const cancelled = await app.inject({
      method: "DELETE",
      url: "/api/library/movies/radarr/7/download",
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json()).toMatchObject({
      status: "cancelled",
      downloadClientRemoved: 1,
    });
    expect(deletedBody).toContain("hashes=dead-hash");
    await app.close();
  });

  it("cancels the movie download without deleting the Radarr movie", async () => {
    const config = makeConfig();
    config.qbittorrent.apiKey = "qbittorrent-key";
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    installFetch((url, init) => {
      calls.push({
        url,
        method: init?.method,
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie/7")) {
        return jsonResponse({ ...movieLookup, id: 7 });
      }
      if (url.includes("radarr.test") && url.includes("/api/v3/queue?")) {
        return jsonResponse({
          records: [
            { id: 11, movieId: 7, title: "Dune.2021.1080p", status: "downloading" },
            { id: 12, movieId: 8, title: "Other.Movie.2020.1080p", status: "downloading" },
          ],
        });
      }
      if (url.includes("radarr.test") && url.includes("/api/v3/queue/11?")) {
        return new Response(null, { status: 200 });
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([
          {
            hash: "dune-hash",
            name: "Dune.2021.1080p.BluRay.x264",
            category: "movies",
            progress: 0.42,
            size: 2_000_000_000,
            state: "downloading",
          },
          {
            hash: "other-hash",
            name: "Other.Movie.2020.1080p",
            category: "movies",
            progress: 0.5,
            size: 1_000_000_000,
            state: "downloading",
          },
        ]);
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/delete") {
        return new Response(null, { status: 200 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/movies/radarr/7/download",
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body).toMatchObject({
      status: "cancelled",
      queueRemoved: 1,
      downloadClientRemoved: 1,
    });
    expect(
      calls.find((call) => call.url.includes("/api/v3/queue/11?"))?.method,
    ).toBe("DELETE");
    expect(calls.some((call) => call.url.includes("/api/v3/queue/12"))).toBe(false);
    expect(calls.some((call) => call.url.includes("/api/v3/movie/7") && call.method === "DELETE")).toBe(false);
    const deleteTorrent = calls.find((call) =>
      call.url.endsWith("/api/v2/torrents/delete"),
    );
    expect(deleteTorrent?.body).toContain("hashes=dune-hash");
    expect(deleteTorrent?.body).not.toContain("other-hash");
    await app.close();
  });

  it("cancels an untracked movie download from a Jellyfin-only movie", async () => {
    const config = makeConfig({
      jellyfin: {
        id: "jellyfin",
        name: "Jellyfin",
        url: "http://jellyfin.test:8096",
        apiKey: "jellyfin-key",
      },
    });
    config.qbittorrent.apiKey = "qbittorrent-key";
    let deletedBody: string | undefined;
    installFetch((url, init) => {
      if (url.includes("jellyfin.test") && url.includes("/Items/jellyfin-movie")) {
        return jsonResponse({
          Id: "jellyfin-movie",
          Name: "Dune",
          Type: "Movie",
          ProductionYear: 2021,
          ProviderIds: { Tmdb: "438631" },
        });
      }
      if (url.includes("radarr.test") && url.endsWith("/api/v3/movie")) {
        return jsonResponse([]);
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([
          {
            hash: "dune-hash",
            name: "Dune.2021.1080p.BluRay.x264",
            category: "movies",
            tags: "churn-direct",
            progress: 0.42,
            size: 2_000_000_000,
            state: "downloading",
          },
        ]);
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/delete") {
        deletedBody = typeof init?.body === "string" ? init.body : undefined;
        return new Response(null, { status: 200 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/movies/jellyfin/jellyfin-movie/download",
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body).toMatchObject({
      status: "cancelled",
      queueRemoved: 0,
      downloadClientRemoved: 1,
    });
    expect(deletedBody).toContain("hashes=dune-hash");
    await app.close();
  });
});

describe("show releases", () => {
  const arrSeasonReleases = [
    {
      guid: "single-guid",
      indexerId: 1,
      indexer: "EZTV (Prowlarr)",
      title: "Example.Show.S01E01.1080p",
      size: 2_000_000_000,
      quality: { quality: { id: 3, name: "WEBDL-1080p" } },
      seasonNumber: 1,
      approved: true,
      rejected: false,
      downloadAllowed: true,
      rejections: [],
      mappedEpisodeInfo: [{ id: 501, seasonNumber: 1, episodeNumber: 1 }],
      languages: [{ id: 1, name: "English" }],
      protocol: "torrent",
      seeders: 12,
      downloadUrl: "https://prowlarr.test/1/download?link=single",
    },
    {
      guid: "pack-guid",
      indexerId: 2,
      indexer: "The Pirate Bay (Prowlarr)",
      title: "Example.Show.S01-03",
      size: 14_000_000_000,
      quality: { quality: { id: 0, name: "Unknown" } },
      seasonNumber: 1,
      seasonNumbers: [1],
      approved: false,
      rejected: true,
      downloadAllowed: true,
      rejections: ["Multi-season releases are not supported", "Unknown is not wanted in profile"],
      mappedEpisodeInfo: [
        { id: 501, seasonNumber: 1, episodeNumber: 1 },
        { id: 502, seasonNumber: 1, episodeNumber: 2 },
      ],
      languages: [{ id: 1, name: "English" }],
      protocol: "torrent",
      seeders: 16,
      downloadUrl: "https://prowlarr.test/2/download?link=pack",
    },
  ];

  const prowlarrSeasonReleases = [
    {
      guid: "single-guid",
      title: "Example.Show.S01E01.1080p",
      size: 2_000_000_000,
      seeders: 12,
      leechers: 1,
      indexerId: 1,
      indexer: "EZTV",
      protocol: "torrent",
      infoHash: "single-hash",
      publishDate: "2026-01-01T00:00:00Z",
      ageHours: 12,
      downloadUrl: "https://prowlarr.test/1/download?link=single",
    },
    {
      guid: "pack-guid",
      title: "Example.Show.S01-03",
      size: 14_000_000_000,
      seeders: 16,
      leechers: 4,
      indexerId: 2,
      indexer: "The Pirate Bay",
      protocol: "torrent",
      infoHash: "pack-hash",
      publishDate: "2026-01-01T00:00:00Z",
      ageHours: 24,
      downloadUrl: "https://prowlarr.test/2/download?link=pack",
    },
  ];

  const series = {
    id: 42,
    title: "Example Show",
    year: 2024,
    tvdbId: 1234,
    path: "/data/media/tv/Example Show",
    seasons: [
      { seasonNumber: 1, monitored: true },
      { seasonNumber: 2, monitored: false },
      { seasonNumber: 3, monitored: false },
    ],
  };

  function installShowReleaseFetch(
    handler: (url: string, init?: RequestInit) => Response | undefined,
  ) {
    return installFetch((url, init) => {
      const handled = handler(url, init);
      if (handled) {
        return handled;
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([]);
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/add") {
        return new Response("Ok.", { status: 200 });
      }
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series/42") && init?.method !== "PUT" && init?.method !== "DELETE") {
        return jsonResponse(series);
      }
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/indexer")) {
        return jsonResponse([
          { id: 1, name: "EZTV (Prowlarr)" },
          { id: 2, name: "The Pirate Bay (Prowlarr)" },
        ]);
      }
      if (url.includes("prowlarr.test") && url.endsWith("/api/v1/indexer")) {
        return jsonResponse([
          { id: 1, name: "EZTV", enable: true },
          { id: 2, name: "The Pirate Bay", enable: true },
        ]);
      }
      if (url.includes("/api/v3/parse")) {
        return arrParseResponse(url, new URL(url).searchParams.get("title") ?? "");
      }
      if (url.includes("prowlarr.test") && url.includes("indexerIds=1")) {
        return jsonResponse([prowlarrSeasonReleases[0]]);
      }
      if (url.includes("prowlarr.test") && url.includes("indexerIds=2")) {
        return jsonResponse([prowlarrSeasonReleases[1]]);
      }
      throw new Error(`unexpected URL ${url}`);
    });
  }

  it("lists per-indexer season releases without exposing upstream ids or URLs", async () => {
    installShowReleaseFetch(() => undefined);

    const app = await buildAuthedServer(makeConfig());
    const body = await waitForCachedReleases(
      app,
      "/api/library/shows/sonarr/42/releases?season=1",
    );
    const releases = flattenCachedReleases(body);

    expect(body).toMatchObject({
      kind: "series-season",
      service: "sonarr",
      targetId: 42,
      seasonNumber: 1,
      state: "ready",
      progress: { finished: 2, total: 2 },
    });
    expect(releases).toHaveLength(2);
    expect(body.groups.map((group: { label: string }) => group.label)).toEqual([
      "1080p",
      "Other",
    ]);
    const pack = releases.find((item) => item.title === "Example.Show.S01-03");
    expect(pack).toMatchObject({
      title: "Example.Show.S01-03",
      multiSeason: true,
      seasonLabel: "Seasons 1\u20133",
      canGrab: true,
      recommended: false,
      approved: true,
      mappedEpisodeCount: 0,
    });
    const single = releases.find(
      (item) => item.title === "Example.Show.S01E01.1080p",
    );
    expect(single).toMatchObject({
      title: "Example.Show.S01E01.1080p",
      approved: true,
      canGrab: true,
      sizeBytes: 2_000_000_000,
      tier: 2,
      tierLabel: "1080p",
    });
    expect(single?.id).toMatch(/^[a-f0-9]{24}$/);
    expect(JSON.stringify(body)).not.toContain("magnet:");
    expect(single).not.toHaveProperty("guid");
    expect(single).not.toHaveProperty("indexerId");
    await app.close();
  });

  it("keeps an indexer outside Sonarr grabbable directly", async () => {
    installShowReleaseFetch((url) => {
      if (url.includes("prowlarr.test") && url.endsWith("/api/v1/indexer")) {
        return jsonResponse([
          { id: 1, name: "EZTV", enable: true },
          { id: 9, name: "Unsynced", enable: true },
        ]);
      }
      if (url.includes("prowlarr.test") && url.includes("indexerIds=9")) {
        return jsonResponse([
          {
            ...prowlarrSeasonReleases[0],
            guid: "unsynced-guid",
            indexerId: 9,
            indexer: "Unsynced",
            infoHash: "unsynced-hash",
          },
        ]);
      }
      return undefined;
    });

    const app = await buildAuthedServer(makeConfig());
    const body = await waitForCachedReleases(
      app,
      "/api/library/shows/sonarr/42/releases?season=1",
    );
    const releases = flattenCachedReleases(body);
    const unsynced = releases.find((release) => release.indexer === "Unsynced");
    expect(unsynced).toMatchObject({ canGrab: true, approved: true });
    expect(unsynced?.downloadDetail).toBeUndefined();
    expect(body.releaseCount).toBe(2);
    await app.close();
  });

  it("sends a multi-season pack to the show root through qBittorrent", async () => {
    let addBody: URLSearchParams | undefined;
    installShowReleaseFetch((url, init) => {
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/add") {
        addBody = new URLSearchParams(String(init?.body));
        return new Response("Ok.", { status: 200 });
      }
      return undefined;
    });

    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-test-key";
    const app = await buildAuthedServer(config);
    const list = await waitForCachedReleases(
      app,
      "/api/library/shows/sonarr/42/releases?season=1",
    );
    const pack = flattenCachedReleases(list).find(
      (item) => item.title === "Example.Show.S01-03",
    ) as { id: string };

    const response = await app.inject({
      method: "POST",
      url: "/api/library/shows/sonarr/42/releases/grab",
      payload: { seasonNumber: 1, releaseId: pack.id },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: "grabbed", title: "Example.Show.S01-03" });
    expect(addBody?.get("urls")).toBe("https://prowlarr.test/2/download?link=pack");
    expect(addBody?.get("savepath")).toBe("/data/media/tv/Example Show");
    expect(addBody?.get("category")).toBe("tv");
    const addedTags = addBody?.get("tags")?.split(",") ?? [];
    expect(addedTags.slice(0, 2)).toEqual(["churn-direct", "churn-series-42"]);
    expect(addedTags[2]).toMatch(/^churn-user-[0-9a-f]{16}$/);
    expect(addBody?.get("contentLayout")).toBe("NoSubfolder");
    await app.close();
  });

  it("sends a single-season release to the season folder", async () => {
    let addBody: URLSearchParams | undefined;
    installShowReleaseFetch((url, init) => {
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/add") {
        addBody = new URLSearchParams(String(init?.body));
        return new Response("Ok.", { status: 200 });
      }
      return undefined;
    });

    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-test-key";
    const app = await buildAuthedServer(config);
    const list = await waitForCachedReleases(
      app,
      "/api/library/shows/sonarr/42/releases?season=1",
    );
    const release = flattenCachedReleases(list).find(
      (item) => item.title === "Example.Show.S01E01.1080p",
    ) as { id: string };

    const response = await app.inject({
      method: "POST",
      url: "/api/library/shows/sonarr/42/releases/grab",
      payload: { seasonNumber: 1, releaseId: release.id },
    });

    expect(response.statusCode).toBe(200);
    expect(addBody?.get("urls")).toBe("https://prowlarr.test/1/download?link=single");
    expect(addBody?.get("savepath")).toBe(
      "/data/media/tv/Example Show/Season 1",
    );
    await app.close();
  });

  it("searches a single episode through per-indexer Prowlarr search", async () => {
    const requestedUrls: string[] = [];
    installShowReleaseFetch((url) => {
      requestedUrls.push(url);
      if (
        url.includes("prowlarr.test") &&
        url.includes("/api/v1/search") &&
        url.includes("indexerIds=1")
      ) {
        return jsonResponse([
          prowlarrSeasonReleases[0],
          {
            ...prowlarrSeasonReleases[0],
            guid: "episode-two-guid",
            title: "Example.Show.S01E02.1080p",
            infoHash: "episode-two-hash",
            downloadUrl: "https://prowlarr.test/1/download?link=two",
          },
        ]);
      }
      return undefined;
    });

    const app = await buildAuthedServer(makeConfig());
    const body = await waitForCachedReleases(
      app,
      "/api/library/shows/sonarr/42/releases?season=1&episode=1",
    );

    expect(body).toMatchObject({
      kind: "series-season",
      targetId: 42,
      seasonNumber: 1,
      episodeNumber: 1,
      state: "ready",
      progress: { finished: 2, total: 2 },
    });
    const releases = flattenCachedReleases(body);
    expect(releases.map((release) => release.title).sort()).toEqual([
      "Example.Show.S01-03",
      "Example.Show.S01E01.1080p",
    ]);
    expect(
      releases.find((release) => release.title === "Example.Show.S01E01.1080p"),
    ).toMatchObject({ episodeLabel: "S01E01", canGrab: true });
    expect(body.progress.indexers).toEqual([
      expect.objectContaining({ id: 1, count: 1 }),
      expect.objectContaining({ id: 2, count: 1 }),
    ]);
    expect(
      requestedUrls.some(
        (url) => url.includes("/api/v3/release?") && url.includes("episodeId"),
      ),
    ).toBe(false);
    await app.close();
  });

  it("searches each season independently", async () => {
    const queried: string[] = [];
    installFetch((url) => {
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series/42")) {
        return jsonResponse(series);
      }
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/indexer")) {
        return jsonResponse([{ id: 1, name: "EZTV (Prowlarr)" }]);
      }
      if (url.includes("prowlarr.test") && url.endsWith("/api/v1/indexer")) {
        return jsonResponse([{ id: 1, name: "EZTV", enable: true }]);
      }
      if (url.includes("/api/v3/parse")) {
        return arrParseResponse(url, new URL(url).searchParams.get("title") ?? "");
      }
      if (url.includes("prowlarr.test") && url.includes("/api/v1/search")) {
        const query = new URL(url).searchParams.get("query");
        queried.push(query ?? "");
        if (query?.includes("S02")) {
          return jsonResponse([
            {
              ...cachedProwlarrRelease("Example.Show.S02E01.1080p", 1),
              guid: "season-two",
            },
          ]);
        }
        return jsonResponse([cachedProwlarrRelease("Example.Show.S01E01.1080p", 1)]);
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    await waitForCachedReleases(app, "/api/library/shows/sonarr/42/releases?season=1");
    const second = await waitForCachedReleases(
      app,
      "/api/library/shows/sonarr/42/releases?season=2",
    );

    expect(queried).toContain("Example Show S01");
    expect(queried).toContain("Example Show S02");
    expect(flattenCachedReleases(second).map((release) => release.title)).toEqual([
      "Example.Show.S02E01.1080p",
    ]);
    await app.close();
  });

  it("sends a selected episode release straight to qBittorrent", async () => {
    let addBody: URLSearchParams | undefined;
    installShowReleaseFetch((url, init) => {
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/add") {
        addBody = new URLSearchParams(String(init?.body));
        return new Response("Ok.", { status: 200 });
      }
      return undefined;
    });

    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-test-key";
    const app = await buildAuthedServer(config);
    const list = await waitForCachedReleases(
      app,
      "/api/library/shows/sonarr/42/releases?season=1&episode=1",
    );
    const release = flattenCachedReleases(list).find(
      (item) => item.title === "Example.Show.S01E01.1080p",
    ) as { id: string };

    const response = await app.inject({
      method: "POST",
      url: "/api/library/shows/sonarr/42/releases/grab",
      payload: { seasonNumber: 1, episodeNumber: 1, releaseId: release.id },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: "grabbed",
      title: "Example.Show.S01E01.1080p",
    });
    expect(addBody?.get("urls")).toBe("https://prowlarr.test/1/download?link=single");
    expect(addBody?.get("savepath")).toBe("/data/media/tv/Example Show/Season 1");
    expect(addBody?.get("category")).toBe("tv");
    await app.close();
  });

  it("returns 404 for a stale release id", async () => {
    installShowReleaseFetch(() => undefined);

    const app = await buildAuthedServer(makeConfig());
    await waitForCachedReleases(app, "/api/library/shows/sonarr/42/releases?season=1");

    const stale = await app.inject({
      method: "POST",
      url: "/api/library/shows/sonarr/42/releases/grab",
      payload: { seasonNumber: 1, releaseId: "0".repeat(24) },
    });
    expect(stale.statusCode).toBe(404);
    expect(stale.json().error.code).toBe("release_not_found");
    await app.close();
  });

  function seasonReleasesAt(index: number) {
    return arrSeasonReleases[index] as (typeof arrSeasonReleases)[number];
  }

  function cachedProwlarrRelease(title: string, indexerId: number) {
    return {
      guid: `guid-${title}`,
      title,
      size: 1_000_000_000,
      seeders: 20,
      leechers: 2,
      indexerId,
      indexer: "EZTV",
      protocol: "torrent",
      infoHash: `hash-${title}`,
      downloadUrl: `https://prowlarr.test/${indexerId}/download?link=${encodeURIComponent(title)}`,
    };
  }

  it("removes only the queue record for the requested episode", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    installFetch((url, init) => {
      if (url.includes("sonarr.test") && url.includes("/api/v3/episode?seriesId=42")) {
        return jsonResponse([
          { id: 501, seriesId: 42, seasonNumber: 1, episodeNumber: 1 },
          { id: 502, seriesId: 42, seasonNumber: 1, episodeNumber: 2 },
        ]);
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/queue?")) {
        return jsonResponse({
          records: [
            {
              id: 10,
              seriesId: 42,
              episodeId: 501,
              seasonNumber: 1,
              status: "downloading",
              trackedDownloadState: "downloading",
            },
            {
              id: 11,
              seriesId: 42,
              episodeId: 502,
              seasonNumber: 1,
              status: "downloading",
              trackedDownloadState: "downloading",
            },
          ],
        });
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/queue/10")) {
        calls.push({ url, method: init?.method });
        return new Response(null, { status: 200 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/shows/sonarr/42/episodes/1/1/download",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: "cancelled",
      service: "sonarr",
      seriesId: 42,
      seasonNumber: 1,
      episodeNumber: 1,
      queueRemoved: 1,
      seasonPack: false,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("DELETE");
    expect(calls[0]?.url).toContain("removeFromClient=true");
    expect(calls[0]?.url).toContain("blocklist=true");
    expect(calls[0]?.url).toContain("skipRedownload=true");
    expect(calls.some((call) => call.url.includes("/api/v3/queue/11"))).toBe(false);
    await app.close();
  });

  it("cancels a season pack that covers the episode", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    installFetch((url, init) => {
      if (url.includes("sonarr.test") && url.includes("/api/v3/episode?seriesId=42")) {
        return jsonResponse([{ id: 601, seriesId: 42, seasonNumber: 2, episodeNumber: 1 }]);
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/queue?")) {
        return jsonResponse({
          records: [
            {
              id: 20,
              seriesId: 42,
              seasonNumber: 2,
              title: "Example.Show.S02.1080p",
              status: "downloading",
              trackedDownloadState: "downloading",
            },
          ],
        });
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/queue/20")) {
        calls.push({ url, method: init?.method });
        return new Response(null, { status: 200 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/shows/sonarr/42/episodes/2/1/download",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: "cancelled",
      queueRemoved: 1,
      seasonPack: true,
    });
    expect(calls).toHaveLength(1);
    await app.close();
  });

  it.each([
    { name: "Example.Show.S01E01.1080p", other: "Example.Show.S01E02.1080p" },
    {
      name: "[Group] Rei no Bangumi - 01 [1080p]",
      tags: "churn-direct, churn-series-42, churn-covers-s1-e1",
      other: "[Group] Rei no Bangumi - 02 [1080p]",
      otherTags: "churn-direct, churn-series-42, churn-covers-s1-e2",
    },
  ])("cancels an untracked qBittorrent episode download: $name", async ({ name, tags, other, otherTags }) => {
    const calls: Array<{ body?: string }> = [];
    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-test-key";
    installFetch((url, init) => {
      if (url.includes("sonarr.test") && url.includes("/api/v3/episode?seriesId=42")) {
        return jsonResponse([
          { id: 501, seriesId: 42, seasonNumber: 1, episodeNumber: 1 },
        ]);
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/queue?")) {
        return jsonResponse({ records: [] });
      }
      if (url.includes("sonarr.test") && url.endsWith("/api/v3/series/42")) {
        return jsonResponse({ id: 42, title: "Example Show", tvdbId: 1234 });
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/info") {
        return jsonResponse([
          {
            hash: "episode-hash",
            name,
            tags,
            category: "tv",
            progress: 0.5,
            size: 1000,
            state: "downloading",
          },
          {
            hash: "other-hash",
            name: other,
            tags: otherTags,
            category: "tv",
            progress: 0.5,
            size: 1000,
            state: "downloading",
          },
        ]);
      }
      if (url === "http://qbittorrent.test:8080/api/v2/torrents/delete") {
        calls.push({
          body: typeof init?.body === "string" ? init.body : undefined,
        });
        return new Response(null, { status: 200 });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/shows/sonarr/42/episodes/1/1/download",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: "cancelled",
      queueRemoved: 0,
      downloadClientRemoved: 1,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toContain("hashes=episode-hash");
    expect(calls[0]?.body).toContain("deleteFiles=false");
    expect(calls[0]?.body).not.toContain("other-hash");
    await app.close();
  });

  it("returns 404 when the episode has no active download", async () => {
    installFetch((url) => {
      if (url.includes("sonarr.test") && url.includes("/api/v3/episode?seriesId=42")) {
        return jsonResponse([{ id: 501, seriesId: 42, seasonNumber: 1, episodeNumber: 1 }]);
      }
      if (url.includes("sonarr.test") && url.includes("/api/v3/queue?")) {
        return jsonResponse({ records: [] });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "DELETE",
      url: "/api/library/shows/sonarr/42/episodes/1/1/download",
    });

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe("download_not_found");
    await app.close();
  });
});

describe("playback", () => {
  const playbackItem = {
    Id: "item-1",
    Name: "Example Movie",
    Type: "Movie",
    ProductionYear: 2020,
    RunTimeTicks: 7_200_000_000,
    Overview: "A film.",
    ImageTags: { Primary: "tag-1" },
    UserData: { PlaybackPositionTicks: 120_000_000, Played: false },
  };

  const playbackInfo = {
    PlaySessionId: "session-1",
    MediaSources: [{ Id: "source-1", SupportsDirectPlay: true }],
  };

  function installPlaybackFetch(): ReturnType<typeof vi.fn> {
    return installFetch((url) => {
      if (url.includes("/PlaybackInfo?")) {
        return jsonResponse(playbackInfo);
      }
      if (/\/Items\/item-1\?/.test(url)) {
        return jsonResponse(playbackItem);
      }
      throw new Error(`unexpected URL ${url}`);
    });
  }

  function installEpisodeFetch(
    current: Record<string, unknown>,
    episodes: Array<Record<string, unknown>> | "fail",
  ): ReturnType<typeof vi.fn> {
    return installFetch((url) => {
      if (url.includes("/PlaybackInfo?")) {
        return jsonResponse(playbackInfo);
      }
      if (/\/Items\/item-1\?/.test(url)) {
        return jsonResponse(current);
      }
      if (/\/Items\/series-1\?/.test(url)) {
        return jsonResponse({
          Id: "series-1",
          Type: "Series",
          ProviderIds: {},
        });
      }
      if (url.includes("/Shows/series-1/Episodes?")) {
        if (episodes === "fail") {
          return jsonResponse({ error: "unavailable" }, 500);
        }
        return jsonResponse({ Items: episodes });
      }
      throw new Error(`unexpected URL ${url}`);
    });
  }

  it("returns playable metadata with a same-origin stream URL", async () => {
    installPlaybackFetch();
    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    const body = response.json();
    expect(body.state).toBe("ok");
    expect(body.item).toMatchObject({
      id: "item-1",
      type: "Movie",
      name: "Example Movie",
      year: 2020,
      runtimeTicks: 7_200_000_000,
      positionTicks: 120_000_000,
      played: false,
      imageUrl: "/api/library/images/item-1?tag=tag-1",
      streamUrl:
        "/api/playback/items/item-1/stream?mediaSourceId=source-1&playSessionId=session-1",
      downloadUrl: "/api/playback/items/item-1/download?mediaSourceId=source-1",
      mediaSourceId: "source-1",
      playSessionId: "session-1",
      directPlay: true,
      playbackMethod: "direct",
    });
    expect(body.item.segments).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("test-user-token");
    await app.close();
  });

  it("proxies the original file download with its attachment filename", async () => {
    const fetchMock = installFetch((url) => {
      if (
        url ===
        "http://jellyfin.test:8096/Items/item-1/Download?mediaSourceId=source-1"
      ) {
        return new Response("movie-bytes", {
          headers: {
            "content-type": "video/mp4",
            "content-length": "11",
            "content-disposition": 'attachment; filename="Example.Movie.mp4"',
          },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1/download?mediaSourceId=source-1",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("video/mp4");
    expect(response.headers["content-disposition"]).toBe(
      'attachment; filename="Example.Movie.mp4"',
    );
    expect(response.body).toBe("movie-bytes");
    for (const [url] of fetchMock.mock.calls) {
      expect(String(url)).not.toContain("test-user-token");
    }
    await app.close();
  });

  it("proxies a subtitle track as WebVTT", async () => {
    const fetchMock = installFetch((url) => {
      if (url.includes("/Videos/item-1/source-1/Subtitles/2/Stream.vtt")) {
        return new Response("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n", {
          headers: { "content-type": "text/vtt" },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1/subtitles/2?mediaSourceId=source-1",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/vtt");
    expect(response.body).toContain("Hello");
    for (const [url] of fetchMock.mock.calls) {
      expect(String(url)).not.toContain("test-user-token");
    }
    await app.close();
  });

  it("can leave HLS subtitle renditions out of the manifest for downloads", async () => {
    const fetchMock = installFetch((url) => {
      if (url.includes("/PlaybackInfo?")) {
        return jsonResponse(playbackInfo);
      }
      if (url.includes("/Videos/item-1/master.m3u8?")) {
        return new Response("#EXTM3U\nmain.m3u8\n", {
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const app = await buildAuthedServer(makeConfig());

    const streaming = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1/hls.m3u8?mediaSourceId=source-1&client=tvos",
    });
    expect(streaming.statusCode).toBe(200);
    const download = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1/hls.m3u8?mediaSourceId=source-1&client=tvos&subtitles=none",
    });
    expect(download.statusCode).toBe(200);

    const masterUrls = fetchMock.mock.calls
      .map(([url]) => String(url))
      .filter((url) => url.includes("/Videos/item-1/master.m3u8?"))
      .map((url) => new URL(url).searchParams);
    expect(masterUrls).toHaveLength(2);
    expect(masterUrls[0]?.get("EnableSubtitlesInManifest")).toBe("true");
    expect(masterUrls[0]?.get("SubtitleMethod")).toBe("Hls");
    expect(masterUrls[1]?.has("EnableSubtitlesInManifest")).toBe(false);
    expect(masterUrls[1]?.has("SubtitleMethod")).toBe(false);
    await app.close();
  });

  it("allows longer than requestTimeoutMs for extracting subtitles", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    try {
      let subtitleSignal: AbortSignal | null | undefined;
      installFetch((url, init) => {
        if (url.includes("/Videos/item-1/source-1/Subtitles/2/Stream.vtt")) {
          subtitleSignal = init?.signal;
          return new Response("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n", {
            headers: { "content-type": "text/vtt" },
          });
        }
        throw new Error(`unexpected URL ${url}`);
      });
      const config = makeConfig();
      const app = await buildAuthedServer(config);
      const response = await app.inject({
        method: "GET",
        url: "/api/playback/items/item-1/subtitles/2?mediaSourceId=source-1",
      });

      expect(response.statusCode).toBe(200);
      const callIndex = timeoutSpy.mock.results.findIndex((result) => result.value === subtitleSignal);
      expect(callIndex).toBeGreaterThanOrEqual(0);
      const timeoutMs = timeoutSpy.mock.calls[callIndex]?.[0] as number;
      expect(timeoutMs).toBeGreaterThanOrEqual(30_000);
      expect(timeoutMs).toBeGreaterThan(config.requestTimeoutMs);
      await app.close();
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it("adds the next episode from Jellyfin's series list", async () => {
    installEpisodeFetch(
      {
        ...playbackItem,
        Type: "Episode",
        Name: "Episode Two",
        SeriesId: "series-1",
        ParentIndexNumber: 1,
        IndexNumber: 2,
      },
      [
        {
          Id: "episode-3",
          Name: "Episode Three",
          Type: "Episode",
          ParentIndexNumber: 1,
          IndexNumber: 3,
        },
        {
          Id: "episode-2",
          Name: "Episode Two",
          Type: "Episode",
          ParentIndexNumber: 1,
          IndexNumber: 2,
        },
        {
          Id: "episode-4",
          Name: "Episode Four",
          Type: "Episode",
          ParentIndexNumber: 1,
          IndexNumber: 4,
        },
      ],
    );

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().item.nextEpisode).toEqual({
      id: "episode-3",
      name: "Episode Three",
      seasonNumber: 1,
      episodeNumber: 3,
    });
    await app.close();
  });

  it("omits the next episode at the end of the series or when Jellyfin fails", async () => {
    const lastEpisode = {
      ...playbackItem,
      Type: "Episode",
      Name: "Finale",
      SeriesId: "series-1",
      ParentIndexNumber: 2,
      IndexNumber: 4,
    };
    installEpisodeFetch(lastEpisode, [
      {
        Id: "episode-1",
        Name: "Finale",
        Type: "Episode",
        ParentIndexNumber: 2,
        IndexNumber: 4,
      },
    ]);
    let app = await buildAuthedServer(makeConfig());
    let response = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().item.nextEpisode).toBeUndefined();
    await app.close();

    installEpisodeFetch(lastEpisode, "fail");
    app = await buildAuthedServer(makeConfig());
    response = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().state).toBe("ok");
    expect(response.json().item.nextEpisode).toBeUndefined();
    await app.close();
  });

  it("adds IntroDB segments warmed for an episode", async () => {
    const config = makeConfig();
    const cacheDir = path.join(
      config.serverDir,
      "cache",
      "releases",
      "introdb",
    );
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(
      path.join(cacheDir, "tt0903747.json"),
      JSON.stringify({
        version: 1,
        imdbId: "tt0903747",
        episodes: {
          s1e2: {
            fetchedAt: "2026-01-01T00:00:00.000Z",
            segments: {
              intro: { startSec: 2.5, endSec: 58 },
              outro: { startSec: 3_300, endSec: 3_500 },
            },
          },
        },
      }),
    );

    installFetch((url) => {
      if (url.includes("/PlaybackInfo?")) {
        return jsonResponse(playbackInfo);
      }
      if (/\/Items\/item-1\?/.test(url)) {
        return jsonResponse({
          ...playbackItem,
          Type: "Episode",
          Name: "Episode Two",
          SeriesId: "series-1",
          ParentIndexNumber: 1,
          IndexNumber: 2,
        });
      }
      if (/\/Items\/series-1\?/.test(url)) {
        return jsonResponse({
          Id: "series-1",
          Type: "Series",
          ProviderIds: { Imdb: "tt0903747" },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().item.segments).toEqual({
      intro: { startSec: 2.5, endSec: 58 },
      outro: { startSec: 3_300, endSec: 3_500 },
    });
    await app.close();
  });

  it("proxies the media stream with Range support", async () => {
    const fetchMock = installFetch((url) => {
      if (url.includes("/Videos/item-1/stream?")) {
        return new Response("video-bytes", {
          status: 206,
          headers: {
            "content-type": "video/mp4",
            "content-length": "11",
            "content-range": "bytes 0-10/100",
            "accept-ranges": "bytes",
          },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1/stream?mediaSourceId=source-1&playSessionId=session-1",
      headers: { range: "bytes=0-10" },
    });

    expect(response.statusCode).toBe(206);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(response.headers["content-range"]).toBe("bytes 0-10/100");
    expect(response.headers["content-length"]).toBe("11");
    expect(response.body).toBe("video-bytes");

    const call = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/Videos/item-1/stream?"),
    );
    expect(call).toBeDefined();
    const [streamUrl, init] = call ?? [];
    expect(String(streamUrl)).toMatch(
      /^http:\/\/jellyfin\.test:8096\/Videos\/item-1\/stream\?/,
    );
    expect(String(streamUrl)).toContain("static=true");
    expect(String(streamUrl)).not.toContain("api_key");
    const headers = init?.headers as Record<string, string>;
    expect(headers["X-Emby-Token"]).toBe("test-user-token");
    expect(headers.range).toBe("bytes=0-10");
    await app.close();
  });

  it("fetches through the configured Jellyfin URL regardless of Host", async () => {
    const fetchMock = installFetch((url) => {
      if (url.includes("/Videos/item-1/stream?")) {
        return new Response("video-bytes", {
          headers: { "content-type": "video/mp4" },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const config = makeConfig({
      jellyfin: { id: "jellyfin", name: "Jellyfin", url: "http://127.0.0.1:8096" },
    });

    const app = await buildAuthedServer(config);
    const response = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1/stream?mediaSourceId=source-1&playSessionId=session-1",
      headers: { host: "100.117.4.8:5173" },
    });

    expect(response.statusCode).toBe(200);
    const streamUrl = fetchMock.mock.calls
      .map(([url]) => String(url))
      .find((url) => url.includes("/Videos/item-1/stream?"));
    expect(streamUrl).toMatch(
      /^http:\/\/127\.0\.0\.1:8096\/Videos\/item-1\/stream\?/,
    );
    await app.close();
  });

  it("uses HLS for sources the browser cannot decode directly", async () => {
    const fetchMock = installFetch((url) => {
      if (url.includes("/PlaybackInfo?")) {
        return jsonResponse({
          PlaySessionId: "session-1",
          MediaSources: [
            {
              Id: "source-1",
              Container: "mkv",
              Bitrate: 8_785_944,
              SupportsDirectPlay: true,
              MediaStreams: [
                { Type: "Video", Codec: "hevc", Height: 822 },
                { Type: "Audio", Codec: "ac3", Channels: 6 },
              ],
            },
          ],
        });
      }
      if (/\/Items\/item-1\?/.test(url)) {
        return jsonResponse(playbackItem);
      }
      if (url.includes("/Videos/item-1/master.m3u8?")) {
        return new Response(
          "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n" +
            "main.m3u8?MediaSourceId=source-1&PlaySessionId=session-1&api_key=test-user-token\n",
          { headers: { "content-type": "application/vnd.apple.mpegurl" } },
        );
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const metadata = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1",
    });
    expect(metadata.json().item).toMatchObject({
      playbackMethod: "hls",
      directPlay: false,
      streamUrl:
        "/api/playback/items/item-1/hls.m3u8?mediaSourceId=source-1&playSessionId=session-1",
    });

    const manifest = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1/hls.m3u8?mediaSourceId=source-1&playSessionId=session-1",
    });
    expect(manifest.statusCode).toBe(200);
    expect(manifest.headers["content-type"]).toContain(
      "application/vnd.apple.mpegurl",
    );
    expect(manifest.body).toContain(
      "/api/playback/items/item-1/jellyfin/main.m3u8",
    );
    expect(manifest.body).not.toContain("api_key");
    expect(manifest.body).not.toContain("test-user-token");

    const master = fetchMock.mock.calls
      .map(([url]) => String(url))
      .find((url) => url.includes("/Videos/item-1/master.m3u8?"));
    expect(master).toBeDefined();
    expect(master).toContain("VideoCodec=h264");
    expect(master).toContain("SegmentContainer=ts");
    expect(master).toContain("AudioCodec=aac");
    expect(master).toContain("MaxHeight=822");
    expect(master).toContain("MediaSourceId=source-1");
    expect(master).toContain("PlaySessionId=session-1");
    expect(master).not.toContain("api_key");
    await app.close();
  });

  it("lets offline HLS downloads exchange a download token for the session cookie", async () => {
    installFetch((url) => {
      if (url.includes("/PlaybackInfo?")) {
        return jsonResponse({
          PlaySessionId: "session-1",
          MediaSources: [
            {
              Id: "source-1",
              Container: "mkv",
              Bitrate: 8_785_944,
              SupportsDirectPlay: false,
              SupportsTranscoding: true,
              MediaStreams: [
                { Type: "Video", Codec: "hevc", Height: 1080 },
                { Type: "Audio", Codec: "eac3", Channels: 6, Index: 1 },
              ],
            },
          ],
        });
      }
      if (/\/Items\/item-1\?/.test(url)) {
        return jsonResponse({ Id: "item-1", Name: "Episode 1", Type: "Episode", RunTimeTicks: 12_000_000_000 });
      }
      if (url.includes("/Videos/item-1/master.m3u8?")) {
        return new Response("#EXTM3U\nmain.m3u8?api_key=test-user-token\n", {
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        });
      }
      if (url.includes("/Videos/item-1/hls1/main/0.ts")) {
        return new Response("segment-bytes", { headers: { "content-type": "video/mp2t" } });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    // Raw app so individual requests can omit the cookie, as AVAssetDownloadURLSession does.
    const app = await buildServer(makeConfig());
    const cookie = await login(app);

    // Normal streaming keeps a clean streamUrl and never sets download cookies.
    const streaming = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1?client=tvos&quality=max",
      headers: { cookie },
    });
    expect(streaming.statusCode).toBe(200);
    expect(streaming.json().item.streamUrl).not.toContain("dl=");

    const metadata = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1?client=tvos&quality=max&download=1",
      headers: { cookie },
    });
    expect(metadata.statusCode).toBe(200);
    const streamUrl = metadata.json().item.streamUrl as string;
    expect(streamUrl).toContain("dl=");

    // AVAssetDownloadURLSession's first playlist fetch arrives with no cookie:
    // the token authenticates it and Set-Cookie hands churn_session to its jar.
    const firstPlaylist = await app.inject({ method: "GET", url: streamUrl });
    expect(firstPlaylist.statusCode).toBe(200);
    const setCookie = firstPlaylist.headers["set-cookie"];
    const setCookieText = Array.isArray(setCookie) ? setCookie.join(";") : (setCookie ?? "");
    expect(setCookieText).toContain(`${cookie};`);
    expect(setCookieText.toLowerCase()).toContain("httponly");
    expect(firstPlaylist.body).toContain("/api/playback/items/item-1/jellyfin/main.m3u8");

    // Segments and subtitles arrive with the cookie set on the playlist (and no dl param).
    const segmentWithCookie = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1/jellyfin/hls1/main/0.ts?PlaySessionId=session-1",
      headers: { cookie: cookie },
    });
    expect(segmentWithCookie.statusCode).toBe(200);
    expect(segmentWithCookie.body).toBe("segment-bytes");

    // Without either the session cookie or the download token, media stays locked.
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/playback/items/item-1/jellyfin/hls1/main/0.ts?PlaySessionId=session-1",
        })
      ).statusCode,
    ).toBe(401);

    // A download token only works on playback GET/HEAD routes, never elsewhere.
    const token = new URL(streamUrl, "http://localhost").searchParams.get("dl")!;
    expect((await app.inject({ method: "GET", url: `/api/library?dl=${token}` })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: `/api/vpn?dl=${token}` })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/playback/items/item-1/stream?dl=wrong-token" })).statusCode).toBe(401);

    // A bogus dl parameter on a valid session cookie does not break normal auth.
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/playback/items/item-1/jellyfin/hls1/main/0.ts?dl=wrong-token",
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(200);

    await app.close();
  });

  it("copies browser-decodable MKV video into HLS while converting audio", async () => {
    const cases = [
      {
        name: "HEVC Main 10",
        video: { Type: "Video", Codec: "hevc", Profile: "Main 10", Height: 1080 },
        direct: "mp4-hvc1-main10",
        videoCodec: "h264,hevc",
      },
      {
        name: "VP9 Profile 0 8-bit",
        video: { Type: "Video", Codec: "vp9", Profile: "Profile 0", BitDepth: 8, Height: 1080 },
        direct: "hls-vp9-8",
        videoCodec: "h264,vp9",
      },
      {
        name: "AV1 Main 10-bit",
        video: { Type: "Video", Codec: "av1", Profile: "Main", BitDepth: 10, Height: 1080 },
        direct: "hls-av1-10",
        videoCodec: "h264,av1",
      },
    ];

    for (const testCase of cases) {
      const fetchMock = installFetch((url) => {
        if (url.includes("/PlaybackInfo?")) {
          return jsonResponse({
            PlaySessionId: "session-1",
            MediaSources: [
              {
                Id: "source-1",
                Container: "mkv",
                Bitrate: 8_785_944,
                SupportsDirectPlay: true,
                MediaStreams: [
                  testCase.video,
                  { Type: "Audio", Codec: "eac3", Channels: 6 },
                ],
              },
            ],
          });
        }
        if (/\/Items\/item-1\?/.test(url)) {
          return jsonResponse(playbackItem);
        }
        if (url.includes("/Videos/item-1/master.m3u8?")) {
          return new Response("#EXTM3U\nmain.m3u8\n", {
            headers: { "content-type": "application/vnd.apple.mpegurl" },
          });
        }
        throw new Error(`unexpected URL ${url}`);
      });

      const app = await buildAuthedServer(makeConfig());
      const metadata = await app.inject({
        method: "GET",
        url: `/api/playback/items/item-1?direct=${testCase.direct}`,
      });
      expect(metadata.statusCode, testCase.name).toBe(200);
      const item = metadata.json().item;
      expect(item, testCase.name).toMatchObject({
        directPlay: false,
        playbackMethod: "hls",
        streamUrl:
          "/api/playback/items/item-1/hls.m3u8?mediaSourceId=source-1" +
          `&playSessionId=session-1&direct=${testCase.direct}`,
      });

      const manifest = await app.inject({ method: "GET", url: item.streamUrl });
      expect(manifest.statusCode, testCase.name).toBe(200);
      const master = fetchMock.mock.calls
        .map(([url]) => String(url))
        .find((url) => url.includes("/Videos/item-1/master.m3u8?"));
      expect(master, testCase.name).toBeDefined();
      expect(master, testCase.name).toContain(
        `VideoCodec=${encodeURIComponent(testCase.videoCodec)}`,
      );
      expect(master, testCase.name).toContain("SegmentContainer=mp4");
      expect(master, testCase.name).toContain("AudioCodec=aac");
      await app.close();
    }
  });

  it("never copies video for a non-max quality tier", async () => {
    const fetchMock = installFetch((url) => {
      if (url.includes("/PlaybackInfo?")) {
        return jsonResponse({
          PlaySessionId: "session-1",
          MediaSources: [
            {
              Id: "source-1",
              Container: "mkv",
              Bitrate: 8_785_944,
              SupportsDirectPlay: true,
              MediaStreams: [
                { Type: "Video", Codec: "vp9", Profile: "Profile 0", BitDepth: 8, Height: 1080 },
                { Type: "Audio", Codec: "eac3", Channels: 6 },
              ],
            },
          ],
        });
      }
      if (/\/Items\/item-1\?/.test(url)) {
        return jsonResponse(playbackItem);
      }
      if (url.includes("/Videos/item-1/master.m3u8?")) {
        return new Response("#EXTM3U\nmain.m3u8\n", {
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const metadata = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1?quality=medium&direct=hls-vp9-8",
    });
    expect(metadata.statusCode).toBe(200);
    const item = metadata.json().item;
    expect(item.directPlay).toBe(false);
    expect(item.streamUrl).not.toContain("direct=");

    const manifest = await app.inject({ method: "GET", url: item.streamUrl });
    expect(manifest.statusCode).toBe(200);
    const master = fetchMock.mock.calls
      .map(([url]) => String(url))
      .find((url) => url.includes("/Videos/item-1/master.m3u8?"));
    expect(master).toBeDefined();
    expect(master).toContain("VideoCodec=h264");
    expect(master).toContain("SegmentContainer=ts");
    await app.close();
  });

  it("offers quality presets and forces a transcode for a chosen tier", async () => {
    const fetchMock = installFetch((url) => {
      if (url.includes("/PlaybackInfo?")) {
        return jsonResponse({
          PlaySessionId: "session-1",
          MediaSources: [
            {
              Id: "source-1",
              Container: "mp4",
              Bitrate: 15_000_000,
              SupportsDirectPlay: true,
              MediaStreams: [
                { Type: "Video", Codec: "h264", Height: 1080 },
                { Type: "Audio", Codec: "aac", Channels: 2 },
              ],
            },
          ],
        });
      }
      if (/\/Items\/item-1\?/.test(url)) {
        return jsonResponse(playbackItem);
      }
      if (url.includes("/Videos/item-1/master.m3u8?")) {
        return new Response("#EXTM3U\nmain.m3u8\n", {
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1?quality=medium",
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.item).toMatchObject({
      playbackMethod: "hls",
      directPlay: false,
      quality: "medium",
      streamUrl:
        "/api/playback/items/item-1/hls.m3u8?mediaSourceId=source-1&playSessionId=session-1&quality=medium",
    });
    expect(body.item.qualities.map((option: { id: string }) => option.id)).toEqual([
      "max",
      "high",
      "medium",
      "low",
    ]);

    const manifest = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1/hls.m3u8?mediaSourceId=source-1&playSessionId=session-1&quality=medium",
    });
    expect(manifest.statusCode).toBe(200);
    const master = fetchMock.mock.calls
      .map(([url]) => String(url))
      .find((url) => url.includes("/Videos/item-1/master.m3u8?"));
    expect(master).toBeDefined();
    expect(master).toContain("VideoCodec=h264");
    expect(master).toContain("SegmentContainer=ts");
    expect(master).toContain("MaxHeight=720");
    expect(master).toContain("VideoBitrate=5000000");
    await app.close();
  });

  it("falls back to max when the source cannot offer the remembered tier", async () => {
    const fetchMock = installFetch((url) => {
      if (url.includes("/PlaybackInfo?")) {
        return jsonResponse({
          PlaySessionId: "session-1",
          MediaSources: [
            {
              Id: "source-1",
              Container: "mp4",
              Bitrate: 1_500_000,
              SupportsDirectPlay: true,
              MediaStreams: [
                { Type: "Video", Codec: "h264", Height: 1080 },
                { Type: "Audio", Codec: "aac", Channels: 2 },
              ],
            },
          ],
        });
      }
      if (/\/Items\/item-1\?/.test(url)) {
        return jsonResponse(playbackItem);
      }
      if (url.includes("/Videos/item-1/master.m3u8?")) {
        return new Response("#EXTM3U\nmain.m3u8\n", {
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1?quality=medium",
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.item).toMatchObject({
      quality: "max",
      directPlay: true,
      playbackMethod: "direct",
      streamUrl:
        "/api/playback/items/item-1/stream?mediaSourceId=source-1&playSessionId=session-1",
    });
    expect(body.item.qualities.map((option: { id: string }) => option.id)).toEqual([
      "max",
    ]);

    const manifest = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1/hls.m3u8?mediaSourceId=source-1&playSessionId=session-1&quality=medium",
    });
    expect(manifest.statusCode).toBe(200);
    const master = fetchMock.mock.calls
      .map(([url]) => String(url))
      .find((url) => url.includes("/Videos/item-1/master.m3u8?"));
    expect(master).toContain("MaxHeight=1080");
    await app.close();
  });

  it("transcodes a direct-playable file for another audio track or image subtitles", async () => {
    const fetchMock = installFetch((url) => {
      if (url.includes("/PlaybackInfo?")) {
        return jsonResponse({
          PlaySessionId: "session-1",
          MediaSources: [
            {
              Id: "source-1",
              Container: "mp4",
              Bitrate: 1_500_000,
              SupportsDirectPlay: true,
              MediaStreams: [
                { Type: "Video", Index: 0, Codec: "h264", Height: 1080 },
                { Type: "Audio", Index: 1, Codec: "aac", IsDefault: true },
                { Type: "Audio", Index: 2, Codec: "aac" },
                { Type: "Subtitle", Index: 3, Codec: "PGSSUB" },
              ],
            },
          ],
        });
      }
      if (/\/Items\/item-1\?/.test(url)) {
        return jsonResponse(playbackItem);
      }
      if (url.includes("/Videos/item-1/master.m3u8?")) {
        return new Response("#EXTM3U\nmain.m3u8\n", {
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const app = await buildAuthedServer(makeConfig());
    const get = (url: string) => app.inject({ method: "GET", url });
    const base = "/api/playback/items/item-1";

    expect((await get(base)).json().item).toMatchObject({
      playbackMethod: "direct",
      audioTrack: 1,
    });
    expect((await get(`${base}?audio=2`)).json().item).toMatchObject({
      playbackMethod: "hls",
      audioTrack: 2,
    });
    const burned = (await get(`${base}?audio=2&subtitle=3`)).json().item;
    expect(burned).toMatchObject({ playbackMethod: "hls", audioTrack: 2, burnedSubtitle: 3 });

    expect((await get(burned.streamUrl)).statusCode).toBe(200);
    const master = fetchMock.mock.calls
      .map(([url]) => String(url))
      .find((url) => url.includes("/Videos/item-1/master.m3u8?"));
    expect(master).toContain("AudioStreamIndex=2");
    expect(master).toContain("SubtitleStreamIndex=3");
    expect(master).toContain("SubtitleMethod=Encode");

    for (const url of [`${base}?audio=3`, `${base}?subtitle=2`, `${base}/hls.m3u8?audio=9`]) {
      const response = await get(url);
      expect(response.statusCode, url).toBe(400);
      expect(response.json().error.code).toBe("invalid_track");
    }
    await app.close();
  });

  it("rejects an unknown quality", async () => {
    installFetch(() => {
      throw new Error("an invalid quality should not reach Jellyfin");
    });
    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1?quality=ultra",
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("invalid_request");
    await app.close();
  });

  it("fills missing stream ids from PlaybackInfo", async () => {
    const fetchMock = installFetch((url) => {
      if (url.includes("/PlaybackInfo?")) {
        return jsonResponse(playbackInfo);
      }
      if (url.includes("/Videos/item-1/stream?")) {
        return new Response("video-bytes", {
          headers: { "content-type": "video/mp4" },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1/stream",
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toBe("video-bytes");
    const streamUrl = fetchMock.mock.calls
      .map(([url]) => String(url))
      .find((url) => url.includes("/Videos/item-1/stream?"));
    expect(streamUrl).toContain("mediaSourceId=source-1");
    expect(streamUrl).toContain("playSessionId=session-1");
    await app.close();
  });

  it("proxies and rewrites an HLS child playlist", async () => {
    installFetch((url) => {
      if (url.includes("/Videos/item-1/main.m3u8?PlaySessionId=session-1")) {
        return new Response(
          "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\n" +
            "hls1/main/0.ts?PlaySessionId=session-1&api_key=secret\n",
          { headers: { "content-type": "application/vnd.apple.mpegurl" } },
        );
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1/jellyfin/main.m3u8?PlaySessionId=session-1",
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain(
      "/api/playback/items/item-1/jellyfin/hls1/main/0.ts?PlaySessionId=session-1",
    );
    expect(response.body).not.toContain("api_key");
    await app.close();
  });

  it("proxies an HLS segment as bytes", async () => {
    installFetch((url) => {
      if (url.includes("/Videos/item-1/hls1/main/0.ts")) {
        return new Response("ts-bytes", {
          headers: { "content-type": "video/mp2t" },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1/jellyfin/hls1/main/0.ts",
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toBe("ts-bytes");
    expect(response.headers["content-type"]).toContain("video/mp2t");
    await app.close();
  });

  it("rejects path escapes", async () => {
    installFetch(() => {
      throw new Error("should not reach Jellyfin");
    });
    const app = await buildAuthedServer(makeConfig());
    // The router normalises a literal `..` segment into a path that matches no
    // route; an encoded slash reaches the handler, whose validator rejects it.
    for (const asset of ["%2e%2e/System/Info", "..%2FSystem/Info"]) {
      const response = await app.inject({
        method: "GET",
        url: `/api/playback/items/item-1/jellyfin/${asset}`,
      });
      expect(response.statusCode).toBe(404);
    }
    const encoded = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1/jellyfin/..%2FSystem/Info",
    });
    expect(encoded.json().error.code).toBe("playback_asset_not_found");
    await app.close();
  });

  it("expires the session when Jellyfin rejects the stream token", async () => {
    installFetch((url) => {
      if (url.includes("/Videos/item-1/stream?")) {
        return new Response("no", { status: 401 });
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1/stream?mediaSourceId=source-1&playSessionId=session-1",
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe("session_expired");
    await app.close();
  });

  it("posts start, progress and stop reports with the session token", async () => {
    const posted: Array<{ url: string; body: unknown }> = [];
    installFetch((url, init) => {
      if (url.includes("/Sessions/Playing")) {
        expect(init?.headers).toMatchObject({
          "X-Emby-Token": "test-user-token",
        });
        const headers = init?.headers as Record<string, string>;
        expect(headers["X-Emby-Device-Id"]).toBeTruthy();
        expect(headers["X-Emby-Device-Id"]).not.toBe("churn-web");
        posted.push({ url, body: JSON.parse(String(init?.body)) });
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const app = await buildAuthedServer(makeConfig());
    const payload = {
      positionTicks: 500,
      mediaSourceId: "source-1",
      playSessionId: "session-1",
      isPaused: false,
    };

    for (const kind of ["start", "progress", "stop"]) {
      const response = await app.inject({
        method: "POST",
        url: `/api/playback/items/item-1/${kind}`,
        payload,
      });
      expect(response.statusCode).toBe(204);
    }

    expect(posted.map((entry) => entry.url)).toEqual([
      "http://jellyfin.test:8096/Sessions/Playing",
      "http://jellyfin.test:8096/Sessions/Playing/Progress",
      "http://jellyfin.test:8096/Sessions/Playing/Stopped",
    ]);
    expect(posted[0]?.body).toMatchObject({
      ItemId: "item-1",
      MediaSourceId: "source-1",
      PlaySessionId: "session-1",
      PositionTicks: 500,
      PlayMethod: "DirectPlay",
      CanSeek: true,
    });
    expect(posted[2]?.body).toMatchObject({ Failed: false, PositionTicks: 500 });
    await app.close();
  });

  it("expires the session when Jellyfin rejects playback reporting", async () => {
    installFetch((url) => {
      if (url.includes("/Sessions/Playing")) {
        return jsonResponse({ error: "unauthorized" }, 401);
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const app = await buildAuthedServer(makeConfig());
    const response = await app.inject({
      method: "POST",
      url: "/api/playback/items/item-1/start",
      payload: { positionTicks: 0 },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe("session_expired");

    const after = await app.inject({ method: "GET", url: "/api/library" });
    expect(after.statusCode).toBe(401);
    expect(after.json().error.code).toBe("unauthenticated");
    await app.close();
  });

  it("maps Jellyfin failures and rejects invalid input", async () => {
    installFetch((url) => {
      if (url.includes("/PlaybackInfo?")) {
        throw new Error("connection refused");
      }
      if (/\/Items\/item-1\?/.test(url)) {
        return jsonResponse(playbackItem);
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const app = await buildAuthedServer(makeConfig());

    const unreachable = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1",
    });
    expect(unreachable.statusCode).toBe(200);
    expect(unreachable.json()).toMatchObject({ state: "unreachable" });

    const invalidId = await app.inject({
      method: "GET",
      url: "/api/playback/items/bad%20id",
    });
    expect(invalidId.statusCode).toBe(400);
    expect(invalidId.json().error.code).toBe("invalid_request");

    const invalidTicks = await app.inject({
      method: "POST",
      url: "/api/playback/items/item-1/progress",
      payload: { positionTicks: -1 },
    });
    expect(invalidTicks.statusCode).toBe(400);
    expect(invalidTicks.json().error.code).toBe("invalid_request");

    const invalidSession = await app.inject({
      method: "GET",
      url: "/api/playback/items/item-1/stream?playSessionId=bad%20id",
    });
    expect(invalidSession.statusCode).toBe(400);
    expect(invalidSession.json().error.code).toBe("invalid_request");
    await app.close();
  });
});

describe("a download that holds a program file", () => {
  it("is blocked by every hash qBittorrent gives for it", async () => {
    const v1 = "a".repeat(40);
    const v2 = "c".repeat(64);
    const config = makeConfig();
    config.qbittorrent.apiKey = "qbt-key";
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/v2/torrents/info")) {
        return jsonResponse([
          { hash: v2.slice(0, 40), infohash_v1: v1, infohash_v2: v2, name: "Fake", tags: "churn-direct" },
        ]);
      }
      if (url.includes("/api/v2/torrents/files")) return jsonResponse([{ name: "setup.exe" }]);
      if (url.endsWith("/api/v2/torrents/delete")) return new Response("Ok.");
      return new Response("", { status: 503 });
    });

    const app = await buildServer(config);
    await vi.waitFor(() => {
      const saved = JSON.parse(
        readFileSync(path.join(config.stateDir, "release-blacklist.json"), "utf8"),
      ) as { entries: unknown[] };
      expect(saved.entries).toEqual([
        expect.objectContaining({ infoHashes: [v2.slice(0, 40), v1, v2] }),
      ]);
    });
    await app.close();
  });
});
