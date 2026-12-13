import "@fastify/cookie";

import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";

import {
  generatePin,
  requireAdmin,
  type ProfileRecord,
  type SessionStore,
} from "../auth.js";
import type { AppConfig } from "../config.js";
import type { DiskShareService } from "../disk-shares.js";
import { ApiError, isUnauthorized, UpstreamError } from "../errors.js";
import { CreateProfileRequest, ManagedProfile, ProfilePinResponse } from "../schemas/auth.js";
import { ErrorResponse, noContent, ref } from "../schemas/common.js";
import { createJellyfinClient } from "../upstream/jellyfin.js";

export interface ProfileDependencies {
  store: SessionStore;
  revokePasskeys: (userId: string) => Promise<void>;
  diskShares: Pick<DiskShareService, "removeOverride">;
}

const ProfileParams = Type.Object({ id: Type.String() });

export function registerProfileRoutes(
  app: FastifyInstance,
  config: AppConfig,
  deps: ProfileDependencies,
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get("/api/profiles", {
    schema: {
      operationId: "listProfiles",
      tags: ["profiles"],
      summary: "List people and any PINs still pending",
      description: "Administrators only.",
      response: {
        200: Type.Array(ref(ManagedProfile), { description: "Everyone churn manages." }),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    requireAdmin(request);
    return deps.store.listProfiles().map(managedProfile);
  });

  api.post("/api/profiles", {
    schema: {
      operationId: "createProfile",
      tags: ["profiles"],
      summary: "Add a person and their Jellyfin user",
      description: "Administrators only.",
      body: ref(CreateProfileRequest),
      response: {
        201: ref(ProfilePinResponse),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    requireAdmin(request);
    const name = parseProfileName(request.body.name);
    if (deps.store.getProfileByName(name)) {
      throw new ApiError(409, "profile_exists", "A person with that name already exists");
    }

    const service = config.services.jellyfin;
    if (!service.apiKey) {
      throw new ApiError(503, "jellyfin_unconfigured", "Set JELLYFIN_API_KEY in server/.env");
    }

    const client = createJellyfinClient(service, config.requestTimeoutMs);
    // Jellyfin answers a duplicate name with a bare 400 that hides the reason,
    // so ask it first and report the same conflict the local check reports.
    // A failed listing is not fatal: creating the user reports its own error.
    const nameTakenUpstream = await client
      .listUsers()
      .then((users) =>
        users.some((user) => user.Name?.trim().toLowerCase() === name.trim().toLowerCase()),
      )
      .catch(() => false);
    if (nameTakenUpstream) {
      throw new ApiError(409, "profile_exists", "A Jellyfin user with that name already exists");
    }

    const pin = generatePin();
    let jellyfinUserId: string | undefined;
    try {
      const created = await client.createUser(name, pin);
      jellyfinUserId = created.Id;
    } catch (error) {
      throw profileRouteError(error, "Jellyfin could not create that user", "profile_create_failed");
    }
    if (!jellyfinUserId) {
      throw new ApiError(
        502,
        "jellyfin_invalid_response",
        "Jellyfin created the user but returned no id",
      );
    }

    const profile = deps.store.createProfile({ name, jellyfinUserId, initialPin: pin });
    reply.code(201);
    return { profile: managedProfile(profile), pin };
  });

  api.post(
    "/api/profiles/:id/pin",
    {
      schema: {
        operationId: "resetProfilePin",
        tags: ["profiles"],
        summary: "Reset a person's PIN and sign them out",
        description: "Administrators only.",
        params: ProfileParams,
        response: {
          200: ref(ProfilePinResponse),
          default: ref(ErrorResponse),
        },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      requireAdmin(request);
      const profile = requireProfile(deps.store, request.params.id);

      const service = config.services.jellyfin;
      if (!service.apiKey) {
        throw new ApiError(503, "jellyfin_unconfigured", "Jellyfin is not configured");
      }

      const pin = generatePin();
      const client = createJellyfinClient(service, config.requestTimeoutMs);
      try {
        await client.setUserPassword(profile.jellyfinUserId, pin);
      } catch (error) {
        throw profileRouteError(error, "Jellyfin could not reset that PIN", "profile_pin_failed");
      }

      deps.store.setProfilePin(profile.id, pin);
      deps.store.destroyAllForUser(profile.jellyfinUserId);
      await deps.revokePasskeys(profile.jellyfinUserId);
      return { profile: managedProfile(profile), pin };
    },
  );

  api.delete("/api/profiles/:id", {
    schema: {
      operationId: "deleteProfile",
      tags: ["profiles"],
      summary: "Delete a person and their Jellyfin user",
      description: "Administrators only.",
      params: ProfileParams,
      response: {
        204: noContent("The person was deleted."),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    requireAdmin(request);
    const profile = requireProfile(deps.store, request.params.id);

    const service = config.services.jellyfin;
    if (service.apiKey) {
      const client = createJellyfinClient(service, config.requestTimeoutMs);
      try {
        await client.deleteUser(profile.jellyfinUserId);
      } catch (error) {
        if (!isNotFound(error)) {
          throw profileRouteError(
            error,
            "Jellyfin could not delete that user",
            "profile_delete_failed",
          );
        }
      }
    }

    deps.store.destroyAllForUser(profile.jellyfinUserId);
    deps.store.deleteProfile(profile.id);
    await deps.diskShares.removeOverride(profile.jellyfinUserId);
    await deps.revokePasskeys(profile.jellyfinUserId);
    return reply.code(204).send();
  });
}

function managedProfile(profile: ProfileRecord): ManagedProfile {
  return {
    id: profile.id,
    name: profile.name,
    initialPin: profile.initialPin,
    passwordSet: profile.initialPin === null,
    createdAt: profile.createdAt,
  };
}

function parseProfileName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new ApiError(400, "invalid_request", "A name is required");
  }
  if (trimmed.length > 32) {
    throw new ApiError(400, "invalid_request", "Name is too long");
  }
  return trimmed;
}

function requireProfile(store: SessionStore, id: string): ProfileRecord {
  const profile = store.getProfile(id);
  if (!profile) {
    throw new ApiError(404, "profile_not_found", "Person not found");
  }
  return profile;
}

function profileRouteError(
  error: unknown,
  fallback: string,
  code: string,
): ApiError {
  if (error instanceof ApiError) {
    return error;
  }
  if (isUnauthorized(error)) {
    return new ApiError(502, code, "Jellyfin rejected the admin API key");
  }
  if (error instanceof UpstreamError) {
    const detail = error.message;
    if (error.status === 400 || error.status === 409) {
      return new ApiError(409, "profile_exists", detail);
    }
    return new ApiError(502, code, `${fallback}: ${detail}`);
  }
  return new ApiError(502, code, fallback);
}

function isNotFound(error: unknown): boolean {
  return error instanceof UpstreamError && error.status === 404;
}
