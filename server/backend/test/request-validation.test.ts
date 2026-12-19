import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_COOKIE_NAME } from "../src/auth.js";
import { loadConfig } from "../src/config.js";
import { createPasskeyStore } from "../src/passkey-store.js";
import { buildServer } from "./support/build-server.js";

const origin = "https://churn.example.com";
const releaseId = "a".repeat(24);

let app: FastifyInstance;
let dir: string;
let cookie: string;
let upstream: Array<{ url: string; body?: string }>;

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
}

beforeEach(async () => {
  upstream = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      upstream.push({ url, body: typeof init?.body === "string" ? init.body : undefined });
      if (url.includes("/Sessions/Playing")) {
        return new Response(null, { status: 204 });
      }
      if (url.endsWith("/Users/AuthenticateByName")) {
        return json({ AccessToken: "token", User: { Id: "user-1", Name: "alex" } });
      }
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
  dir = mkdtempSync(path.join(tmpdir(), "churn-requests-"));
  createPasskeyStore(dir).add({
    id: "credential",
    origin,
    publicKey: "key",
    counter: 0,
    userId: "user-1",
    accessToken: "token",
    deviceId: "device",
    label: "Laptop",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  app = await buildServer(
    loadConfig({
      serverDir: dir,
      readDotEnv: false,
      detectLan: () => undefined,
      env: {
        CHURN_STATE_DIR: dir,
        CHURN_PASSKEY_ORIGIN: origin,
        SONARR_API_KEY: "a".repeat(32),
        RADARR_API_KEY: "b".repeat(32),
      },
    }),
  );
  const session = app.sessionStore.create({ id: "user-1", name: "alex", isAdmin: false }, "token", {
    kind: "direct",
    deviceId: "device",
  });
  cookie = `${SESSION_COOKIE_NAME}=${session.cookieValue}`;
  upstream = [];
});

afterEach(async () => {
  await app.close();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

function send(method: "GET" | "POST" | "DELETE", url: string, payload?: object) {
  return app.inject({
    method,
    url,
    headers: { cookie, host: "churn.example.com", origin },
    ...(payload ? { payload } : {}),
  });
}

async function expectRejected(response: ReturnType<typeof send>, label: string) {
  const { statusCode, json: body } = await response;
  expect(statusCode, label).toBe(400);
  expect(body().error.code, label).toBe("invalid_request");
  expect(upstream, label).toEqual([]);
}

describe("request validation", () => {
  it("never turns a missing season into season 0", async () => {
    const url = "/api/library/shows/sonarr/5/releases/grab";
    for (const seasonNumber of [null, false, "1", -1, 1.5]) {
      await expectRejected(
        send("POST", url, { seasonNumber, releaseId }),
        `season ${String(seasonNumber)}`,
      );
    }
    await expectRejected(
      send("POST", url, { seasonNumber: 1, episodeNumber: null, releaseId }),
      "episode",
    );
    await expectRejected(send("POST", url, { seasonNumber: 1, releaseId: "nope" }), "release");
    await expectRejected(send("POST", url), "no body");
  });

  it("checks path and query values as strings", async () => {
    const shows = "/api/library/shows";
    for (const url of [
      `${shows}/sonarr/5/releases`,
      `${shows}/sonarr/5/releases?season=`,
      `${shows}/sonarr/5/releases?season=1e2`,
      `${shows}/sonarr/5/releases?season=1&season=2`,
      `${shows}/sonarr/5/releases?season=1&episode=x`,
      `${shows}/jellyfin/5/releases?season=1`,
      `${shows}/plex/5`,
      `${shows}/sonarr/abc`,
      `${shows}/sonarr/0/downloads`,
      "/api/library/movies/radarr/abc",
      "/api/library/movies/0/releases",
      "/api/library/movies/12345678901/releases",
      "/api/library/images/item-1?maxWidth=0",
      "/api/playback/items/item-1?audio=x",
      "/api/playback/items/item-1?subtitle=-1",
      "/api/playback/items/item-1/hls.m3u8?audio=1.5",
      "/api/playback/items/item-1/subtitles/1",
      "/api/playback/items/item-1/subtitles/x?mediaSourceId=source",
    ]) {
      await expectRejected(send("GET", url), url);
    }
  });

  it("only looks at the id that belongs to the kind of request", async () => {
    await expectRejected(send("POST", "/api/requests", { kind: "movie", tvdbId: 1 }), "wrong id");
    await expectRejected(
      send("POST", "/api/requests", {
        kind: "series",
        tvdbId: 1,
        options: { rootFolderPath: " " },
      }),
      "blank folder",
    );
    await expectRejected(send("POST", "/api/requests", { kind: "movie" }), "missing movie id");
    await expectRejected(send("POST", "/api/requests", { kind: "series" }), "missing series id");
    await expectRejected(
      send("POST", "/api/requests", { kind: "movie", imdbId: "tt123" }),
      "short imdb id",
    );
    await expectRejected(
      send("POST", "/api/requests", { kind: "series", imdbId: "nm1234567" }),
      "malformed imdb id",
    );
    // Valid, so it gets as far as calling Radarr, which the test does not stub.
    const stray = await send("POST", "/api/requests", { kind: "movie", tmdbId: 1, tvdbId: "x" });
    expect(stray.json().error.code).toBe("upstream_error");
    expect(upstream.length).toBeGreaterThan(0);
    upstream = [];
    const byImdbId = await send("POST", "/api/requests", {
      kind: "movie",
      imdbId: "tt1234567",
    });
    expect(byImdbId.json().error.code).toBe("upstream_error");
    expect(upstream.length).toBeGreaterThan(0);
  });
});

describe("playback reports", () => {
  const url = "/api/playback/items/item-1/progress";

  it("accepts a report without a body", async () => {
    expect((await send("POST", url)).statusCode).toBe(204);
    expect(upstream).toHaveLength(1);
  });

  it("forwards known fields and ignores the rest", async () => {
    const response = await send("POST", url, {
      positionTicks: 72_000_000_000,
      isPaused: true,
      playbackMethod: "hls",
      extra: "x",
    });
    expect(response.statusCode).toBe(204);
    const sent = JSON.parse(upstream[0]?.body ?? "{}");
    expect(sent).toMatchObject({
      PositionTicks: 72_000_000_000,
      IsPaused: true,
      PlayMethod: "Transcode",
    });
    expect(sent).not.toHaveProperty("extra");
  });

  it("rejects bad values instead of reporting position zero", async () => {
    for (const report of [
      { positionTicks: null },
      { positionTicks: 1.5 },
      { positionTicks: "1" },
      { isPaused: "yes" },
      { playSessionId: "bad id" },
      { mediaSourceId: "" },
      { playbackMethod: "stream" },
    ]) {
      await expectRejected(send("POST", url, report), JSON.stringify(report));
    }
  });
});

describe("responses no other test reaches", () => {
  it("starts fresh release searches", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("/api/v3/movie/7")) {
          return json({ id: 7, title: "Dune", year: 2021, tmdbId: 438631 });
        }
        if (url.includes("/api/v3/series/5")) {
          return json({
            id: 5,
            title: "Severance",
            tvdbId: 371980,
            seasons: [{ seasonNumber: 1 }],
          });
        }
        return json([]);
      }),
    );
    for (const url of [
      "/api/library/movies/7/releases/refresh",
      "/api/library/shows/sonarr/5/releases/refresh?season=1",
    ]) {
      const response = await send("POST", url);
      expect(response.statusCode, url).toBe(200);
      expect(response.json(), url).toHaveProperty("groups");
    }
  });

  it("lists, adds and removes passkeys", async () => {
    const listed = await send("GET", "/api/auth/passkeys");
    expect(listed.json()).toEqual([
      { id: "credential", label: "Laptop", createdAt: "2026-01-01T00:00:00.000Z" },
    ]);

    const options = await send("POST", "/api/auth/passkeys/register/options", {
      username: " alex ",
      password: "secret",
      label: "Phone",
    });
    expect(options.statusCode).toBe(200);
    expect(options.json()).toMatchObject({
      rp: { id: "churn.example.com" },
      user: { name: "alex" },
      authenticatorSelection: { userVerification: "required" },
    });

    expect((await send("POST", "/api/auth/passkeys/register/cancel")).statusCode).toBe(204);
    expect((await send("DELETE", "/api/auth/passkeys/credential")).statusCode).toBe(204);
    expect((await send("GET", "/api/auth/passkeys")).json()).toEqual([]);
  });

  it("needs exactly one of profileId and username to add a passkey", async () => {
    const url = "/api/auth/passkeys/register/options";
    const rest = { password: "secret", label: "Phone" };
    await expectRejected(send("POST", url, rest), "neither");
    await expectRejected(send("POST", url, { ...rest, username: "a", profileId: "b" }), "both");
  });
});
