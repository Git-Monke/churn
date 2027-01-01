import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";

import { createActivityFeed } from "../activity-feed.js";
import { requireAuth } from "../auth.js";
import type { AppConfig } from "../config.js";
import { mediaOwnerTag } from "../direct-grab.js";
import type { ReleaseEventStore } from "../release-events.js";
import { ActivityResponse } from "../schemas/activity.js";
import { ErrorResponse, ref } from "../schemas/common.js";

export function registerActivityRoutes(
  app: FastifyInstance,
  config: AppConfig,
  events?: ReleaseEventStore,
): void {
  const feed = createActivityFeed(config);

  app.withTypeProvider<TypeBoxTypeProvider>().get("/api/activity", {
    schema: {
      operationId: "getActivity",
      tags: ["activity"],
      summary: "List active downloads",
      response: { 200: ref(ActivityResponse), default: ref(ErrorResponse) },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const auth = requireAuth(request);
    const response = await feed.get();
    return {
      ...response,
      repicks: events?.list(5) ?? [],
      blocked: events?.listBlocked(5, mediaOwnerTag(auth.user.id)) ?? [],
    };
  });
}
