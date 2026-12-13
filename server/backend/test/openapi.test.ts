import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildOpenApi, OPENAPI_PATH } from "../scripts/openapi.js";
import { loadConfig } from "../src/config.js";
import { buildServer } from "./support/build-server.js";

interface Operation {
  operationId: string;
  security?: unknown[];
  responses: Record<string, unknown>;
}

let generated: string;
let operations: Array<{ method: string; url: string; operation: Operation }>;
let app: FastifyInstance;
let serverDir: string;
const registered = new Set<string>();

beforeAll(async () => {
  generated = await buildOpenApi();
  const document = JSON.parse(generated) as { paths: Record<string, Record<string, Operation>> };
  operations = Object.entries(document.paths).flatMap(([route, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({
      method: method.toUpperCase(),
      url: `/api${route.replace(/\{[^}]+\}/g, "x")}`,
      operation,
    })),
  );
  serverDir = mkdtempSync(path.join(tmpdir(), "churn-openapi-test-"));
  app = await buildServer(
    loadConfig({ serverDir, env: {}, readDotEnv: false, detectLan: () => undefined }),
    {
      beforeRoutes: (instance) => {
        instance.addHook("onRoute", (route) => {
          for (const method of [route.method].flat()) {
            if (method !== "HEAD" && route.url.startsWith("/api/")) {
              registered.add(`${method} ${route.url.replace(/:\w+|\*/g, "x")}`);
            }
          }
        });
      },
    },
  );
});

afterAll(async () => {
  await app?.close();
  rmSync(serverDir, { recursive: true, force: true });
});

describe("OpenAPI document", () => {
  it("is up to date; run `npm run openapi` in server/ if this fails", () => {
    expect(readFileSync(OPENAPI_PATH, "utf8") === generated).toBe(true);
  });

  it("describes every API route", () => {
    expect(operations.map(({ method, url }) => `${method} ${url}`).sort()).toEqual(
      [...registered].sort(),
    );
  });

  it("gives every operation a unique id and a success response", () => {
    const ids = operations.map(({ operation }) => operation.operationId);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { operation } of operations) {
      expect(Object.keys(operation.responses), operation.operationId).toContainEqual(
        expect.stringMatching(/^[23]/),
      );
    }
  });

  it("marks exactly the routes that work signed out as public", async () => {
    for (const { method, url, operation } of operations) {
      const response = await app.inject({ method: method as "GET", url });
      const needsSession =
        response.statusCode === 401 && response.json().error.code === "unauthenticated";
      expect(needsSession, operation.operationId).toBe(operation.security?.length !== 0);
    }
  });
});

describe("unreadable requests", () => {
  it("answers malformed JSON with a 400 instead of a server error", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { "content-type": "application/json" },
      payload: "{",
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("invalid_request");
    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("keeps the status of an unsupported media type", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { "content-type": "application/xml" },
      payload: "<a/>",
    });
    expect(response.statusCode).toBe(415);
    expect(response.json().error.code).toBe("invalid_request");
  });
});

describe("schema validation", () => {
  it("rejects a bad body without coercing it", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "churn-validation-"));
    const probe = await buildServer(
      loadConfig({
        serverDir: directory,
        env: {},
        readDotEnv: false,
        detectLan: () => undefined,
      }),
      {
        beforeRoutes: (instance) => {
          instance.post(
            "/probe",
            {
              schema: {
                body: {
                  type: "object",
                  required: ["season"],
                  properties: { season: { type: "integer" } },
                },
              },
            },
            async (_request, reply) => reply.code(204).send(),
          );
        },
      },
    );
    try {
      for (const season of [null, false, "1"]) {
        const response = await probe.inject({ method: "POST", url: "/probe", payload: { season } });
        expect(response.statusCode, String(season)).toBe(400);
        expect(response.json().error).toEqual({
          code: "invalid_request",
          message: "body/season must be integer",
        });
      }
      const valid = await probe.inject({ method: "POST", url: "/probe", payload: { season: 1 } });
      expect(valid.statusCode).toBe(204);
    } finally {
      await probe.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
