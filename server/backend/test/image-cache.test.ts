import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { AppConfig } from "../src/config.js";
import { createImageCache } from "../src/image-cache.js";
import { buildServer } from "./support/build-server.js";

let testCounter = 0;
const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), `${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeConfig(serverDir = tempDir("churn-image-routes")): AppConfig {
  return {
    host: "127.0.0.1",
    port: 4000,
    serverDir,
    frontendDist: "/tmp/churn-test/frontend/dist",
    requestTimeoutMs: 2_000,
    releaseTimeoutMs: 2_000,
    searchTimeoutMs: 2_000,
    sessionTtlMs: 12 * 60 * 60 * 1000,
    stateDir: path.join(serverDir, ".churn-state"),
    cookieSecure: "auto",
    services: {
      jellyfin: {
        id: "jellyfin",
        name: "Jellyfin",
        url: "http://jellyfin.test:8096",
        apiKey: "jellyfin-key",
      },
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

const testAuthResult = {
  AccessToken: "test-user-token",
  User: { Id: "test-user", Name: "tester", Policy: { IsAdministrator: true } },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function imageResponse(bytes: number[], contentType = "image/jpeg", status = 200): Response {
  return new Response(new Uint8Array(bytes), {
    status,
    headers: { "content-type": contentType },
  });
}

async function buildAuthedServer(config: AppConfig) {
  const app = await buildServer(config);
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "tester", password: "test-password" },
  });
  expect(login.statusCode).toBe(200);
  const setCookie = login.headers["set-cookie"];
  const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  const cookie = (cookieHeader ?? "").split(";")[0] ?? "";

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

function isImageUrl(url: string): boolean {
  return url.includes("/Images/") || url.startsWith("https://image.tmdb.org/");
}

function installFetch(handler: (url: string) => Response | Promise<Response>) {
  const mock = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/Users/AuthenticateByName")) {
      return jsonResponse(testAuthResult);
    }
    if (!isImageUrl(url)) {
      return jsonResponse([]); // background Sonarr/Radarr pollers on startup
    }
    return handler(url);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

function imageCalls(mock: ReturnType<typeof installFetch>): string[] {
  return mock.mock.calls.map(([input]) => String(input)).filter(isImageUrl);
}

describe("image cache", () => {
  it("dedupes concurrent loads, persists to disk, and expires by maxAge", async () => {
    const cacheDir = tempDir("churn-image-cache-unit");
    const now = { offsetMs: 0 };
    const wallNow = () => Date.now() + now.offsetMs;
    let loads = 0;
    const loader = async () => {
      loads += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { body: Buffer.from(`image-${loads}`), contentType: "image/png" };
    };

    const first = createImageCache({ cacheDir, now: wallNow, maxAgeMs: 1_000 });
    const [a, b] = await Promise.all([first.getOrLoad("k", loader), first.getOrLoad("k", loader)]);
    expect(loads).toBe(1);
    expect(a?.body.toString()).toBe("image-1");
    expect(b?.body.toString()).toBe("image-1");

    await first.getOrLoad("k", loader);
    expect(loads).toBe(1);

    const second = createImageCache({ cacheDir, now: wallNow, maxAgeMs: 1_000 });
    const fromDisk = await second.getOrLoad("k", loader);
    expect(fromDisk?.body.toString()).toBe("image-1");
    expect(fromDisk?.contentType).toBe("image/png");
    expect(loads).toBe(1);

    now.offsetMs += 2_000;
    const afterExpiry = await second.getOrLoad("k", loader);
    expect(afterExpiry?.body.toString()).toBe("image-2");
    expect(loads).toBe(2);
  });

  it("caps concurrent upstream loads while memory hits bypass the limit", async () => {
    const cache = createImageCache({ cacheDir: tempDir("churn-image-cap"), maxConcurrentLoads: 2 });
    let active = 0;
    let peak = 0;
    let releaseSlow!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    let twoStarted!: () => void;
    const startedTwo = new Promise<void>((resolve) => {
      twoStarted = resolve;
    });

    await cache.getOrLoad("warm", async () => ({
      body: Buffer.from("warm"),
      contentType: "image/png",
    }));
    const pending = Array.from({ length: 8 }, (_, i) =>
      cache.getOrLoad(`cold-${i}`, async () => {
        active += 1;
        peak = Math.max(peak, active);
        if (active === 2) twoStarted();
        try {
          await gate;
          await new Promise((resolve) => setTimeout(resolve, 5));
          return { body: Buffer.from(`cold-${i}`), contentType: "image/jpeg" };
        } finally {
          active -= 1;
        }
      }),
    );

    // While 2 upstream slots are occupied, a cached poster resolves immediately.
    await startedTwo;
    const warmHit = await cache.getOrLoad("warm", async () => {
      throw new Error("warm key should not hit upstream");
    });
    expect(warmHit?.body.toString()).toBe("warm");
    expect(active).toBe(2);
    releaseSlow();

    const results = await Promise.all(pending);
    expect(results.map((r) => r?.body.toString())).toEqual(
      Array.from({ length: 8 }, (_, i) => `cold-${i}`),
    );
    expect(peak).toBeLessThanOrEqual(2);
  });
});
