import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";

import { API_VERSION } from "../api-version.js";
import { ErrorResponse, ref } from "../schemas/common.js";
import { HealthResponse, MetaResponse } from "../schemas/system.js";

export function registerHealthRoutes(app: FastifyInstance, pushFeatures: string[] = []): void {
  app.withTypeProvider<TypeBoxTypeProvider>().get("/api/health", {
    schema: {
      operationId: "getHealth",
      tags: ["system"],
      summary: "Check that the backend is running",
      security: [],
      response: { 200: ref(HealthResponse), default: ref(ErrorResponse) },
    },
  }, async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return { status: "ok" as const };
  });

  app.withTypeProvider<TypeBoxTypeProvider>().get("/api/meta", {
    schema: {
      operationId: "getMeta",
      tags: ["system"],
      summary: "Discover supported API versions and features before signing in",
      security: [],
      response: { 200: ref(MetaResponse), default: ref(ErrorResponse) },
    },
  }, async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return {
      api: { versions: [API_VERSION], current: API_VERSION },
      features: ["device-pairing", "device-approval", "playback", "playback-client-tvos", "profiles", "release-search", "requests", "stats", "vpn-check", ...pushFeatures],
    };
  });
}
