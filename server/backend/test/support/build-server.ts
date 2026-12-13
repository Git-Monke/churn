import { Ajv, type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { afterEach, expect } from "vitest";

import type { AppConfig } from "../../src/config.js";
import { buildServer as buildRealServer, type BuildServerOptions } from "../../src/server.js";

type JsonObject = Record<string, unknown>;

const violations: string[] = [];

afterEach(() => {
  expect(violations.splice(0), "responses that do not match their schema").toEqual([]);
});

/**
 * The real server, with every JSON response checked against its route's schema.
 * Production sends responses unchecked, so this is what keeps schemas honest.
 */
export function buildServer(
  config: AppConfig,
  options: BuildServerOptions = {},
): Promise<FastifyInstance> {
  return buildRealServer(config, {
    ...options,
    beforeRoutes: async (app) => {
      await options.beforeRoutes?.(app);
      checkResponses(app);
    },
  });
}

function checkResponses(app: FastifyInstance): void {
  const validators = new Map<unknown, ValidateFunction>();
  let ajv: Ajv | undefined;

  const validatorFor = (schema: unknown): ValidateFunction => {
    let validate = validators.get(schema);
    if (!validate) {
      if (!ajv) {
        ajv = new Ajv({ strict: false, allErrors: true });
        addFormats.default(ajv);
        for (const shared of Object.values(app.getSchemas())) {
          ajv.addSchema(closed(shared) as JsonObject);
        }
      }
      validate = ajv.compile(closed(schema) as JsonObject);
      validators.set(schema, validate);
    }
    return validate;
  };

  app.addHook("onSend", async (request, reply, payload) => {
    const contentType = String(reply.getHeader("content-type") ?? "");
    if (typeof payload !== "string" || !contentType.startsWith("application/json")) {
      return;
    }
    const schema = responseSchema(request, reply.statusCode);
    if (!schema) {
      return;
    }
    const validate = validatorFor(schema);
    if (!validate(JSON.parse(payload))) {
      const problems = validate.errors?.map(
        (error) => `${error.instancePath || "/"} ${error.message} ${JSON.stringify(error.params)}`,
      );
      violations.push(
        `${request.method} ${request.url} ${reply.statusCode}: ${problems?.join("; ")}`,
      );
    }
  });
}

function responseSchema(request: FastifyRequest, status: number): unknown {
  // Errors share one envelope, including those sent outside any route.
  if (status >= 400) {
    return { $ref: "ErrorResponse#" };
  }
  const responses = request.routeOptions.schema?.response as JsonObject | undefined;
  if (!responses) {
    return undefined;
  }
  // A success status the route does not declare matches nothing.
  return responses[status] ?? { not: {} };
}

/** Copy a schema so that undeclared fields are failures. */
function closed(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(closed);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const copy: JsonObject = Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, closed(child)]),
  );
  if (
    copy.type === "object" &&
    copy.additionalProperties === undefined &&
    copy.patternProperties === undefined
  ) {
    copy.additionalProperties = false;
  }
  return copy;
}
