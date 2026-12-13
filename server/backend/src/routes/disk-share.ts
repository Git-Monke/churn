import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";
import { Type, type Static } from "typebox";

import { requireAdmin, requireAuth, type SessionStore } from "../auth.js";
import type { DeleteSuggestionTarget, DiskShareService } from "../disk-shares.js";
import { ApiError } from "../errors.js";
import { ArrIdParam, ErrorResponse, ref, stringEnum } from "../schemas/common.js";
import {
  DeleteSuggestionsResponse,
  DiskShareAdminResponse,
  DiskShareLimitResponse,
  DiskShareSettings,
  DiskShareSummary,
  SetDiskShareLimitRequest,
} from "../schemas/disk-share.js";

export interface DiskShareRouteDependencies {
  service: DiskShareService;
  sessions: SessionStore;
}

const SuggestionsQuery = Type.Object({
  service: Type.Optional(stringEnum(["sonarr", "radarr"])),
  id: Type.Optional(ArrIdParam),
});

export function registerDiskShareRoutes(
  app: FastifyInstance,
  deps: DiskShareRouteDependencies,
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get("/api/disk-share", {
    schema: {
      operationId: "getDiskShare",
      tags: ["disk-share"],
      summary: "Get the signed-in person's share of the disk",
      response: {
        200: ref(DiskShareSummary),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    return deps.service.summary(requireAuth(request).user);
  });

  api.get(
    "/api/disk-share/suggestions",
    {
      schema: {
        operationId: "getDeleteSuggestions",
        tags: ["disk-share"],
        summary: "List titles that could be deleted to make room",
        description:
          "`service` and `id` together leave out the title being downloaded; send both or neither.",
        querystring: SuggestionsQuery,
        response: {
          200: ref(DeleteSuggestionsResponse),
          default: ref(ErrorResponse),
        },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const auth = requireAuth(request);
      return deps.service.suggestions(auth.user, parseExclude(request.query));
    },
  );

  api.get("/api/disk-share/admin", {
    schema: {
      operationId: "getDiskShareAdmin",
      tags: ["disk-share"],
      summary: "Get everyone's share of the disk",
      description: "Administrators only.",
      response: {
        200: ref(DiskShareAdminResponse),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    requireAdmin(request);
    return deps.service.adminSummary();
  });

  api.put("/api/disk-share/settings", {
    schema: {
      operationId: "updateDiskShareSettings",
      tags: ["disk-share"],
      summary: "Turn disk shares on or off",
      description: "Administrators only.",
      body: ref(DiskShareSettings),
      response: {
        200: ref(DiskShareSettings),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    requireAdmin(request);
    const { enabled } = request.body;
    await deps.service.setEnabled(enabled);
    return { enabled };
  });

  api.put(
    "/api/disk-share/users/:profileId",
    {
      schema: {
        operationId: "setDiskShareLimit",
        tags: ["disk-share"],
        summary: "Set a person's limit",
        description: "Administrators only.",
        params: Type.Object({ profileId: Type.String() }),
        body: ref(SetDiskShareLimitRequest),
        response: {
          200: ref(DiskShareLimitResponse),
          default: ref(ErrorResponse),
        },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      requireAdmin(request);
      const profile = deps.sessions.getProfile(request.params.profileId);
      if (!profile) {
        throw new ApiError(404, "profile_not_found", "Person not found");
      }
      const { limitBytes } = request.body;
      await deps.service.setUserLimit(profile.jellyfinUserId, limitBytes);
      return { profileId: profile.id, limitBytes };
    },
  );
}

/** The title being downloaded; both parts or neither. */
function parseExclude(
  query: Static<typeof SuggestionsQuery>,
): DeleteSuggestionTarget | undefined {
  const { service, id } = query;
  if (service === undefined && id === undefined) {
    return undefined;
  }
  if (service === undefined || id === undefined) {
    throw new ApiError(400, "invalid_request", "service and id must be sent together");
  }
  return { service, arrId: Number(id) };
}
