import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";

import type { ActivityFeed } from "../activity-feed.js";
import type { ReleaseEventStore } from "../release-events.js";
import { ActivityResponse } from "../schemas/activity.js";
import { ErrorResponse, ref } from "../schemas/common.js";

export function registerActivityRoutes(
  app: FastifyInstance,
  feed: ActivityFeed,
  events?: ReleaseEventStore,
): void {
  app.withTypeProvider<TypeBoxTypeProvider>().get("/api/activity", {
    schema: {
      operationId: "getActivity",
      tags: ["activity"],
      summary: "List active downloads",
      response: { 200: ref(ActivityResponse), default: ref(ErrorResponse) },
    },
  }, async (_request, reply) => {
    reply.header("cache-control", "no-store");
    const response = await feed.get();
    return { ...response, repicks: events?.list(5) ?? [] };
  });
}
