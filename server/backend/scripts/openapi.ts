import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import swagger from "@fastify/swagger";

import { SESSION_COOKIE_NAME } from "../src/auth.js";
import { loadConfig } from "../src/config.js";
import { buildServer } from "../src/server.js";

export const OPENAPI_PATH = fileURLToPath(new URL("../../openapi.json", import.meta.url));

/**
 * Version of the API, not of churn. Releases only bump the Cargo files, so a
 * release number here would leave the committed document stale every time.
 */
const API_VERSION = "1";

/** Build the OpenAPI document from the routes the server registers. */
export async function buildOpenApi(): Promise<string> {
  // An empty directory and environment keep local keys and services out of it.
  const serverDir = mkdtempSync(path.join(tmpdir(), "churn-openapi-"));
  try {
    const config = loadConfig({
      serverDir,
      env: {},
      readDotEnv: false,
      detectLan: () => undefined,
    });
    const app = await buildServer(config, {
      beforeRoutes: async (instance) => {
        await instance.register(swagger, {
          openapi: {
            openapi: "3.1.0",
            info: {
              title: "churn",
              version: API_VERSION,
              description:
                "Generated from the route schemas in server/backend/src. Run `npm run openapi` in server/ to update it.",
            },
            servers: [{ url: "/api" }],
            security: [{ session: [] }],
            components: {
              securitySchemes: {
                session: { type: "apiKey", in: "cookie", name: SESSION_COOKIE_NAME },
              },
            },
          },
          // Use the schema's own name; the default is def-0, def-1, ...
          refResolver: {
            buildLocalReference: (json, _baseUri, _fragment, index) =>
              typeof json.$id === "string" ? json.$id : `def-${index}`,
          },
          transform: ({ schema, url }) => ({
            schema: schema?.operationId ? schema : { ...schema, hide: true },
            url,
          }),
        });
      },
    });
    try {
      await app.ready();
      return `${JSON.stringify(app.swagger(), null, 2)}\n`;
    } finally {
      await app.close();
    }
  } finally {
    rmSync(serverDir, { recursive: true, force: true });
  }
}
