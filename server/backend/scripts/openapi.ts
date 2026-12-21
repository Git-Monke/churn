import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import swagger from "@fastify/swagger";
import type { OpenAPIV3_1 } from "openapi-types";

import { API_VERSION, VERSIONED_API_PREFIX } from "../src/api-version.js";
import { SESSION_COOKIE_NAME } from "../src/auth.js";
import { loadConfig } from "../src/config.js";
import { buildServer } from "../src/server.js";

export const OPENAPI_PATH = fileURLToPath(new URL("../../openapi.json", import.meta.url));

/** Correct two things the swagger plugin cannot express. */
function tidy(document: Partial<OpenAPIV3_1.Document>): Partial<OpenAPIV3_1.Document> {
  const paths: OpenAPIV3_1.PathsObject = {};
  for (const [url, item] of Object.entries(document.paths ?? {})) {
    for (const operation of Object.values(item ?? {}) as OpenAPIV3_1.OperationObject[]) {
      // Fastify's wildcard needs a real parameter name.
      for (const parameter of operation.parameters ?? []) {
        if ("name" in parameter && parameter.name === "*") {
          parameter.name = "path";
        }
      }
      // A body that may be null may also be left out.
      const body = operation.requestBody;
      if (body && "content" in body) {
        const schema = body.content["application/json"]?.schema;
        if (schema && "anyOf" in schema) {
          body.required = !schema.anyOf?.some(
            (option) => "type" in option && option.type === "null",
          );
        }
      }
    }
    paths[url.replace("{*}", "{path}")] = item;
  }
  return { ...document, paths };
}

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
              version: String(API_VERSION),
              description:
                "Generated from the route schemas in server/backend/src. Run `npm run openapi` in server/ to update it.",
            },
            servers: [{ url: "/api" }, { url: VERSIONED_API_PREFIX }],
            security: [{ session: [] }, { device: [] }],
            components: {
              securitySchemes: {
                device: { type: "http", scheme: "bearer" },
                session: { type: "apiKey", in: "cookie", name: SESSION_COOKIE_NAME },
              },
            },
          },
          // Use the schema's own name; the default is def-0, def-1, ...
          refResolver: {
            buildLocalReference: (json, _baseUri, _fragment, index) =>
              typeof json.$id === "string" ? json.$id : `def-${index}`,
          },
          transformObject: (document) =>
            "openapiObject" in document
              ? tidy(document.openapiObject as Partial<OpenAPIV3_1.Document>)
              : document.swaggerObject,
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
