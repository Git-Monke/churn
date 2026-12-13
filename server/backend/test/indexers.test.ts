import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_COOKIE_NAME } from "../src/auth.js";
import { loadConfig } from "../src/config.js";
import { buildServer } from "./support/build-server.js";

const SECRET = "tracker-password";

interface Call {
  method: string;
  path: string;
  body: any;
}

let root: string;
let app: FastifyInstance;
let calls: Call[];
let indexers: any[];
let schemas: any[];
let statuses: any[];
let tags: any[];
/** Answer Prowlarr gives when it tests an indexer. */
let rejection: string | undefined;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function schema(definitionName: string, overrides: Record<string, unknown> = {}) {
  return {
    name: definitionName,
    definitionName,
    implementation: "Cardigann",
    configContract: "CardigannSettings",
    privacy: "public",
    protocol: "torrent",
    description: `${definitionName} description`,
    language: "en-US",
    enable: true,
    indexerUrls: [`https://${definitionName}.test/`, `https://mirror.${definitionName}.test/`],
    capabilities: { categories: [{ id: 5000, subCategories: [] }] },
    presets: [],
    fields: [
      { name: "definitionFile", value: definitionName },
      { name: "baseUrl", value: null },
    ],
    ...overrides,
  };
}

const nyaa = () =>
  schema("nyaasi", {
    name: "Nyaa.si",
    capabilities: {
      categories: [
        { id: 2000, subCategories: [{ id: 2020 }] },
        { id: 5000, subCategories: [{ id: 5070 }] },
      ],
    },
    fields: [
      { name: "definitionFile", value: "nyaasi" },
      { name: "baseUrl", value: null },
      { name: "prefer_magnet_links", value: true },
      { name: "sonarr_compatibility", value: false },
      { name: "strip_s01", value: false },
      { name: "radarr_compatibility", value: false },
    ],
  });

async function prowlarr(url: string, init?: RequestInit): Promise<Response> {
  const { pathname } = new URL(url);
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ method, path: pathname, body });
  const rejected = () => json([{ propertyName: "", errorMessage: rejection }], 400);

  switch (`${method} ${pathname}`) {
    case "GET /api/v1/indexer":
      return json(indexers);
    case "GET /api/v1/indexer/schema":
      return json(schemas);
    case "GET /api/v1/indexerstatus":
      return json(statuses);
    case "GET /api/v1/tag":
      return json(tags);
    case "GET /api/v1/appprofile":
      return json([{ id: 4 }]);
    case "POST /api/v1/indexer": {
      if (body.enable && rejection) {
        return rejected();
      }
      const created = { ...body, id: 50 };
      indexers.push(created);
      return json(created, 201);
    }
    case "POST /api/v1/indexer/test":
      return rejection ? rejected() : json({});
    case "PUT /api/v1/indexer/bulk":
      indexers = indexers.map((entry) =>
        body.ids.includes(entry.id) ? { ...entry, enable: body.enable } : entry,
      );
      return json(indexers, 202);
  }
  const id = Number(pathname.split("/").pop());
  if (method === "GET") {
    return json(indexers.find((entry) => entry.id === id));
  }
  if (method === "DELETE") {
    indexers = indexers.filter((entry) => entry.id !== id);
    return json({});
  }
  throw new Error(`unexpected request ${method} ${url}`);
}

async function build(env: Record<string, string> = { PROWLARR_API_KEY: "prowlarr-key" }) {
  return buildServer(
    loadConfig({
      serverDir: root,
      env: { PROWLARR_URL: "http://prowlarr.test:9696", ...env },
      readDotEnv: false,
      detectLan: () => undefined,
    }),
  );
}

function request(method: string, url: string, payload?: object, isAdmin = true) {
  const session = app.sessionStore.create({ id: "user", name: "Someone", isAdmin }, "token");
  return app.inject({
    method: method as "GET",
    url,
    cookies: { [SESSION_COOKIE_NAME]: session.cookieValue },
    ...(payload ? { payload } : {}),
  });
}

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "churn-indexers-"));
  calls = [];
  rejection = undefined;
  statuses = [];
  tags = [{ id: 9, label: "flaresolverr" }];
  schemas = [nyaa(), schema("eztv", { name: "EZTV" })];
  indexers = [
    { ...schema("eztv", { name: "EZTV" }), id: 1 },
    {
      ...schema("secret-club", { name: "Secret Club", privacy: "private", enable: false }),
      id: 2,
      fields: [{ name: "password", value: SECRET }],
    },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | URL | Request, init?: RequestInit) => prowlarr(String(input), init)),
  );
  app = await build();
});

afterEach(async () => {
  await app.close();
  vi.unstubAllGlobals();
  // A background write can still be landing just after the server closes.
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
});

describe("indexer access", () => {
  it.each([
    ["GET", "/api/indexers", undefined],
    ["GET", "/api/indexers/catalog", undefined],
    ["POST", "/api/indexers", { definition: "nyaasi" }],
    ["PATCH", "/api/indexers/1", { enabled: false }],
    ["POST", "/api/indexers/1/test", undefined],
    ["DELETE", "/api/indexers/1", undefined],
  ])("refuses %s %s to people who are not admins", async (method, url, payload) => {
    const response = await request(method, url, payload, false);
    expect(response.statusCode).toBe(403);
    expect(calls).toEqual([]);
  });

  it("says so when Prowlarr is not configured", async () => {
    await app.close();
    app = await build({});
    for (const url of ["/api/indexers", "/api/indexers/catalog"]) {
      const response = await request("GET", url);
      expect(response.statusCode).toBe(503);
      expect(response.json().error.code).toBe("prowlarr_unconfigured");
    }
  });
});

describe("configured indexers", () => {
  it("lists every indexer without its settings", async () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    statuses = [
      { indexerId: 1, disabledTill: future },
      { indexerId: 2, disabledTill: "2020-01-01T00:00:00Z" },
    ];
    const response = await request("GET", "/api/indexers");
    expect(response.json()).toEqual([
      {
        id: 1,
        name: "EZTV",
        enabled: true,
        privacy: "public",
        contentTypes: ["tv"],
        retryAt: future,
      },
      { id: 2, name: "Secret Club", enabled: false, privacy: "private", contentTypes: ["tv"] },
    ]);
    expect(response.body).not.toContain(SECRET);
  });

  it("switches an indexer without testing it", async () => {
    const response = await request("PATCH", "/api/indexers/1", { enabled: false });
    expect(response.json()).toMatchObject({ id: 1, enabled: false });
    expect(calls.filter((call) => call.method !== "GET")).toEqual([
      { method: "PUT", path: "/api/v1/indexer/bulk", body: { ids: [1], enable: false } },
    ]);
  });

  it("removes an indexer", async () => {
    expect((await request("DELETE", "/api/indexers/1")).statusCode).toBe(204);
    expect(indexers.map((entry) => entry.id)).toEqual([2]);
  });

  it("reports a passing and a failing test", async () => {
    expect((await request("POST", "/api/indexers/2/test")).json()).toEqual({ ok: true });
    // Prowlarr needs the stored settings back to test a private tracker.
    expect(calls.at(-1)?.body.fields).toEqual([{ name: "password", value: SECRET }]);

    rejection = "Unable to connect to indexer";
    const response = await request("POST", "/api/indexers/2/test");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: false, detail: "Unable to connect to indexer" });
  });

  it("answers 404 for an indexer that is gone", async () => {
    for (const [method, url, payload] of [
      ["PATCH", "/api/indexers/99", { enabled: true }],
      ["POST", "/api/indexers/99/test", undefined],
      ["DELETE", "/api/indexers/99", undefined],
    ] as const) {
      const response = await request(method, url, payload);
      expect(response.statusCode, url).toBe(404);
      expect(response.json().error.code).toBe("indexer_not_found");
    }
  });
});

describe("catalog", () => {
  it("offers only public torrent sites with movies or TV", async () => {
    schemas.push(
      schema("private", { privacy: "private" }),
      schema("semi", { privacy: "semiPrivate" }),
      schema("usenet", { protocol: "usenet" }),
      schema("books", { capabilities: { categories: [{ id: 7000 }] } }),
      schema("adult", { capabilities: { categories: [{ id: 6000, subCategories: [{ id: 6010 }] }] } }),
    );
    const response = await request("GET", "/api/indexers/catalog");
    expect(response.json().indexers).toEqual([
      {
        definition: "eztv",
        name: "EZTV",
        description: "eztv description",
        language: "en-US",
        contentTypes: ["tv"],
        added: true,
      },
      {
        definition: "nyaasi",
        name: "Nyaa.si",
        description: "nyaasi description",
        language: "en-US",
        contentTypes: ["movies", "tv", "anime"],
        added: false,
      },
    ]);
  });

  const schemaCalls = () => calls.filter((call) => call.path.endsWith("/schema")).length;

  it("is cached, but still notices indexers that were just removed", async () => {
    await request("GET", "/api/indexers/catalog");
    indexers = [];
    const second = await request("GET", "/api/indexers/catalog");
    expect(schemaCalls()).toBe(1);
    expect(second.json().indexers.every((entry: { added: boolean }) => !entry.added)).toBe(true);
  });

  it("does not cache the short list Prowlarr gives without its definitions", async () => {
    schemas = [schema("SubsPlease", { implementation: "SubsPlease" })];
    await request("GET", "/api/indexers/catalog");
    await request("GET", "/api/indexers/catalog");
    expect(schemaCalls()).toBe(2);
  });
});

describe("adding an indexer", () => {
  const created = () => calls.find((call) => call.method === "POST")?.body;

  it("builds the request from Prowlarr's own template", async () => {
    const response = await request("POST", "/api/indexers", { definition: "nyaasi" });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ id: 50, name: "Nyaa.si", enabled: true });
    expect(created()).toMatchObject({
      name: "Nyaa.si",
      enable: true,
      appProfileId: 4,
      priority: 25,
      tags: [9],
      fields: [
        { name: "definitionFile", value: "nyaasi" },
        { name: "baseUrl", value: "https://nyaasi.test/" },
        { name: "prefer_magnet_links", value: true },
        { name: "sonarr_compatibility", value: true },
        { name: "strip_s01", value: true },
        { name: "radarr_compatibility", value: true },
      ],
    });
  });

  it("works without FlareSolverr", async () => {
    tags = [];
    expect((await request("POST", "/api/indexers", { definition: "nyaasi" })).statusCode).toBe(201);
    expect(created().tags).toEqual([]);
  });

  it("adds nothing when the test fails, unless forced", async () => {
    rejection = "Unable to connect to indexer";
    const failed = await request("POST", "/api/indexers", { definition: "nyaasi" });
    expect(failed.statusCode).toBe(422);
    expect(failed.json().error).toEqual({
      code: "indexer_test_failed",
      message: "Unable to connect to indexer",
    });
    expect(indexers).toHaveLength(2);

    const forced = await request("POST", "/api/indexers", { definition: "nyaasi", force: true });
    expect(forced.statusCode).toBe(201);
    expect(forced.json()).toMatchObject({ id: 50, enabled: true });
  });

  it("refuses unknown, private and duplicate indexers", async () => {
    schemas.push(schema("private", { privacy: "private" }));
    for (const definition of ["nope", "private"]) {
      const response = await request("POST", "/api/indexers", { definition });
      expect(response.statusCode).toBe(404);
    }
    const duplicate = await request("POST", "/api/indexers", { definition: "eztv" });
    expect(duplicate.statusCode).toBe(409);
    expect(created()).toBeUndefined();
  });
});
