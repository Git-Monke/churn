import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";

import { ErrorResponse, ref } from "../schemas/common.js";
import { HealthResponse } from "../schemas/system.js";

export function registerHealthRoutes(app: FastifyInstance): void {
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
}
