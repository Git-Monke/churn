import "@fastify/cookie";
import { createHash, randomUUID } from "node:crypto";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { Type } from "typebox";

import {
  requireAdmin,
  requirePerson,
  type AuthContext,
  type AuthSessionKind,
  type AuthUser,
  type LoginThrottle,
  type SessionStore,
} from "../auth.js";
import { parsePasskeyOrigin, type AppConfig } from "../config.js";
import { ApiError, isUnauthorized } from "../errors.js";
import type { PasskeyOriginStore, PasskeyRecord, PasskeyStore } from "../passkey-store.js";
import { Session } from "../schemas/auth.js";
import { ErrorResponse, noContent, ref } from "../schemas/common.js";
import {
  Passkey,
  PasskeyAuthenticationOptions,
  PasskeyAuthenticationResult,
  PasskeyAvailability,
  PasskeyOrigin,
  PasskeyOriginRequest,
  PasskeyRegistrationOptions,
  PasskeyRegistrationRequest,
  PasskeyRegistrationResult,
} from "../schemas/passkeys.js";
import { createJellyfinClient } from "../upstream/jellyfin.js";
import { mapAuthUser, sessionPayload, setSessionCookie } from "./auth.js";

const TTL = 5 * 60_000;
const MAX_CHALLENGES = 256;
const MAX_CHALLENGES_PER_CLIENT = 16;
const MAX_KEYS = 20;

/**
 * The verify routes describe their body but do not validate it up front. A
 * challenge is spent on any attempt, and SimpleWebAuthn judges the response.
 */
const skipValidation = () => () => true;

interface PendingRegistration {
  label: string;
  user: AuthUser;
  profileId?: string;
  deviceId: string;
  accessToken: string;
}

interface Challenge {
  expected: string;
  expiresAt: number;
  ip: string;
  registration?: PendingRegistration;
}

function jsonObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(400, "invalid_request", "Invalid passkey response.");
  }
  return value as Record<string, unknown>;
}

/**
 * WebAuthn user handle. Profile passkeys get their own handle so two people
 * sharing a Jellyfin account stay separate credentials on the authenticator.
 */
export function passkeyHandle(origin: string, userId: string, profileId?: string) {
  const scope = profileId ? `${userId}\0${profileId}` : userId;
  return createHash("sha256").update(origin).update("\0").update(scope).digest();
}

function publicKey(record: PasskeyRecord) {
  return {
    id: record.id, label: record.label, createdAt: record.createdAt,
    lastUsedAt: record.lastUsedAt,
  };
}

function rejected() {
  return new ApiError(400, "passkey_rejected", "The passkey could not be verified. Try again or use your password.");
}

export function registerPasskeyRoutes(
  app: FastifyInstance,
  config: AppConfig,
  store: PasskeyStore,
  originStore: PasskeyOriginStore,
  sessions: SessionStore,
  throttle: LoginThrottle,
) {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const challenges = new Map<string, Challenge>();

  function client(token?: string, deviceId?: string) {
    return createJellyfinClient(config.services.jellyfin, config.requestTimeoutMs, token, { deviceId });
  }

  async function revoke(registration: Pick<PendingRegistration, "accessToken" | "deviceId">) {
    try {
      await client(registration.accessToken, registration.deviceId).logout(registration.accessToken);
    } catch {
      // Churn's credential and sessions are already gone.
    }
  }

  function cleanExpired() {
    for (const [id, challenge] of challenges) {
      if (challenge.expiresAt > Date.now()) continue;
      challenges.delete(id);
      if (challenge.registration) void revoke(challenge.registration);
    }
  }

  const timer = setInterval(cleanExpired, 30_000);
  timer.unref();
  app.addHook("onClose", async () => {
    clearInterval(timer);
    const pending = [...challenges.values()];
    challenges.clear();
    await Promise.all(pending.flatMap(({ registration }) => registration ? [revoke(registration)] : []));
  });

  function requireOrigin(request: FastifyRequest, reply: FastifyReply): string {
    reply.header("cache-control", "no-store");
    const origin = originStore.get();
    if (!origin || request.headers.origin !== origin) {
      throw new ApiError(403, "passkey_origin", "Open Churn at its configured HTTPS address to use passkeys.");
    }
    return origin;
  }

  function ensureRoom(ip: string) {
    cleanExpired();
    let mine = 0;
    for (const challenge of challenges.values()) {
      if (challenge.ip === ip) mine += 1;
    }
    if (mine >= MAX_CHALLENGES_PER_CLIENT || challenges.size >= MAX_CHALLENGES) {
      throw new ApiError(429, "too_many_challenges", "Too many passkey attempts. Try again shortly.");
    }
  }

  function limit(key: string, reply: FastifyReply) {
    const decision = throttle.check(key);
    if (!decision.allowed) {
      reply.header("retry-after", String(decision.retryAfterSeconds ?? 60));
      throw new ApiError(429, "too_many_attempts", "Too many attempts. Try again later.");
    }
  }

  function cookieName(registering: boolean) {
    return registering ? "churn_passkey_registration" : "churn_passkey_authentication";
  }

  function take(request: FastifyRequest, reply: FastifyReply, registering: boolean) {
    const name = cookieName(registering);
    const id = request.cookies[name];
    reply.clearCookie(name, { path: "/api/auth/passkeys" });
    if (!id) return;
    const challenge = challenges.get(id);
    if (!challenge || !!challenge.registration !== registering) return;
    challenges.delete(id);
    if (challenge.expiresAt > Date.now()) return challenge;
    if (challenge.registration) void revoke(challenge.registration);
  }

  function issue(request: FastifyRequest, reply: FastifyReply, expected: string, origin: string, registration?: PendingRegistration) {
    ensureRoom(request.ip);
    const id = randomUUID();
    challenges.set(id, { expected, registration, ip: request.ip, expiresAt: Date.now() + TTL });
    reply.setCookie(cookieName(!!registration), id, {
      httpOnly: true, sameSite: "strict", secure: origin.startsWith("https:"),
      path: "/api/auth/passkeys", maxAge: TTL / 1000,
    });
  }

  function checkProfile(auth: Pick<AuthContext, "profileId">, userId: string) {
    if (!auth.profileId) return undefined;
    const profile = sessions.getProfile(auth.profileId);
    if (!profile || profile.initialPin !== null || profile.jellyfinUserId !== userId) {
      throw new ApiError(403, "passkey_profile", "Sign in with your password to continue.");
    }
    return profile;
  }

  function enrollableProfile(profileId: string) {
    const profile = sessions.getProfile(profileId);
    if (!profile) throw new ApiError(404, "profile_not_found", "Person not found");
    if (profile.initialPin !== null) {
      throw new ApiError(
        403,
        "passkey_profile",
        "Set a password for this person before adding a passkey.",
      );
    }
    return profile;
  }

  async function remove(records: PasskeyRecord[]) {
    store.remove(records);
    for (const record of records) sessions.destroyAllForPasskey(record.id);
    await sessions.flush();
    await Promise.all(records.map(revoke));
  }

  api.get("/api/auth/passkeys/available", {
    schema: {
      operationId: "getPasskeyAvailability",
      tags: ["passkeys"],
      summary: "Check whether passkeys can be used",
      security: [],
      response: {
        200: ref(PasskeyAvailability),
        default: ref(ErrorResponse),
      },
    },
  }, async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return { origin: originStore.get() ?? null };
  });

  api.put("/api/auth/passkeys/origin", {
    schema: {
      operationId: "updatePasskeyOrigin",
      tags: ["passkeys"],
      summary: "Change the address passkeys use",
      description: "Administrators only. Existing passkeys are kept for the old address.",
      body: ref(PasskeyOriginRequest),
      response: {
        200: ref(PasskeyOrigin),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    requireAdmin(request);
    let origin: string | undefined;
    try {
      origin = parsePasskeyOrigin(request.body.origin);
    } catch {
      origin = undefined;
    }
    if (!origin) {
      throw new ApiError(
        400,
        "invalid_request",
        "Enter an HTTPS address such as https://churn.example.com. Use http://localhost for development.",
      );
    }
    originStore.set(origin);
    return { origin };
  });

  api.get("/api/auth/passkeys", {
    schema: {
      operationId: "listPasskeys",
      tags: ["passkeys"],
      summary: "List the signed-in person's passkeys",
      response: {
        200: Type.Array(ref(Passkey), { description: "Their passkeys." }),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const auth = requirePerson(request);
    const origin = originStore.get();
    return store
      .list(auth.user.id)
      .filter((record) => record.origin === origin && record.profileId === auth.profileId)
      .map(publicKey);
  });

  api.post("/api/auth/passkeys/register/options", {
    schema: {
      operationId: "startPasskeyRegistration",
      tags: ["passkeys"],
      summary: "Start adding a passkey",
      description: "Only from churn's configured origin.",
      security: [],
      body: ref(PasskeyRegistrationRequest),
      response: {
        200: ref(PasskeyRegistrationOptions),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    const expectedOrigin = requireOrigin(request, reply);
    const { profileId, username, password, label } = request.body;
    if (!password || password.length > 1024 || !label.trim() || label.trim().length > 50 ||
        (profileId === undefined) === (username === undefined)) {
      throw new ApiError(400, "invalid_request", "Enter your password and a name for the passkey.");
    }
    const accountName = username?.trim() ?? "";
    if (!accountName && profileId === undefined) {
      throw new ApiError(400, "invalid_request", "Enter your username.");
    }
    const key = `passkey-register:${request.ip}|${profileId ?? accountName.toLowerCase()}`;
    limit(key, reply);
    const profile = profileId !== undefined ? enrollableProfile(profileId) : undefined;
    ensureRoom(request.ip);
    const previous = take(request, reply, true);
    if (previous?.registration) void revoke(previous.registration);

    const deviceId = randomUUID();
    let accessToken: string | undefined;
    try {
      const authenticated = await client(undefined, deviceId).authenticate(
        profile ? profile.name : accountName,
        password,
      );
      accessToken = authenticated.AccessToken;
      const user = mapAuthUser(authenticated.User);
      if (!accessToken || !user || authenticated.User?.Policy?.IsDisabled ||
          (profile && user.id !== profile.jellyfinUserId)) {
        throw rejected();
      }
      const registered = store.list(user.id);
      if (registered.length >= MAX_KEYS) {
        throw new ApiError(409, "passkey_limit", "Remove an existing passkey before adding another.");
      }
      const options = await generateRegistrationOptions({
        rpName: "Churn",
        rpID: new URL(expectedOrigin).hostname,
        userName: profile ? `${user.name} / ${profile.name}` : user.name,
        userDisplayName: profile ? profile.name : user.name,
        userID: passkeyHandle(expectedOrigin, user.id, profile?.id),
        timeout: TTL,
        attestationType: "none",
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      });
      issue(request, reply, options.challenge, expectedOrigin, {
        label: label.trim(), user, profileId: profile?.id, deviceId, accessToken,
      });
      throttle.reset(key);
      return options;
    } catch (error) {
      if (accessToken) void revoke({ accessToken, deviceId });
      if (isUnauthorized(error)) {
        throttle.recordFailure(key);
        throw new ApiError(403, "invalid_password", "The Jellyfin password was incorrect.");
      }
      throw error;
    }
  });

  api.post("/api/auth/passkeys/register/cancel", {
    schema: {
      operationId: "cancelPasskeyRegistration",
      tags: ["passkeys"],
      summary: "Abandon adding a passkey",
      description: "Only from churn's configured origin.",
      security: [],
      response: {
        204: noContent("Cancelled."),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    requireOrigin(request, reply);
    const challenge = take(request, reply, true);
    if (challenge?.registration) void revoke(challenge.registration);
    return reply.code(204).send();
  });

  app.post("/api/auth/passkeys/register/verify", {
    validatorCompiler: skipValidation,
    schema: {
      operationId: "finishPasskeyRegistration",
      tags: ["passkeys"],
      summary: "Finish adding a passkey and sign in",
      description: "Only from churn's configured origin.",
      security: [],
      body: ref(PasskeyRegistrationResult),
      response: {
        200: ref(Session),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    const expectedOrigin = requireOrigin(request, reply);
    const challenge = take(request, reply, true);
    const pending = challenge?.registration;
    if (!challenge || !pending) throw rejected();
    let saved = false;
    try {
      let result;
      try {
        result = await verifyRegistrationResponse({
          response: jsonObject(request.body) as unknown as RegistrationResponseJSON,
          expectedChallenge: challenge.expected,
          expectedOrigin,
          expectedRPID: new URL(expectedOrigin).hostname,
          requireUserVerification: true,
        });
      } catch {
        throw rejected();
      }
      if (!result.verified) throw rejected();
      if (pending.profileId) enrollableProfile(pending.profileId);
      if (store.list(pending.user.id).length >= MAX_KEYS) throw rejected();
      const credential = result.registrationInfo.credential;
      const record: PasskeyRecord = {
        id: credential.id, origin: expectedOrigin,
        publicKey: Buffer.from(credential.publicKey).toString("base64url"),
        counter: credential.counter, userId: pending.user.id, profileId: pending.profileId,
        accessToken: pending.accessToken, deviceId: pending.deviceId, label: pending.label,
        createdAt: new Date().toISOString(),
      };
      saved = store.add(record);
      if (!saved) throw rejected();
      const kind: AuthSessionKind = pending.profileId
        ? "profile"
        : pending.user.isAdmin ? "admin" : "direct";
      const session = sessions.create(pending.user, pending.accessToken, {
        kind, profileId: pending.profileId, deviceId: pending.deviceId, passkeyId: record.id,
      });
      setSessionCookie(reply, request, config, session.cookieValue);
      return sessionPayload(config, pending.user, kind, session.record, pending.profileId);
    } finally {
      if (!saved) void revoke(pending);
    }
  });

  api.post("/api/auth/passkeys/authenticate/options", {
    schema: {
      operationId: "startPasskeySignIn",
      tags: ["passkeys"],
      summary: "Start signing in with a passkey",
      description: "Only from churn's configured origin.",
      security: [],
      response: {
        200: ref(PasskeyAuthenticationOptions),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    const expectedOrigin = requireOrigin(request, reply);
    limit(`passkey-auth:${request.ip}`, reply);
    take(request, reply, false);
    const options = await generateAuthenticationOptions({
      rpID: new URL(expectedOrigin).hostname, userVerification: "required", timeout: TTL,
    });
    issue(request, reply, options.challenge, expectedOrigin);
    return options;
  });

  app.post("/api/auth/passkeys/authenticate/verify", {
    validatorCompiler: skipValidation,
    schema: {
      operationId: "finishPasskeySignIn",
      tags: ["passkeys"],
      summary: "Finish signing in with a passkey",
      description: "Only from churn's configured origin.",
      security: [],
      body: ref(PasskeyAuthenticationResult),
      response: {
        200: ref(Session),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    const expectedOrigin = requireOrigin(request, reply);
    const key = `passkey-auth:${request.ip}`;
    limit(key, reply);
    const challenge = take(request, reply, false);
    if (!challenge) throw rejected();
    const response = jsonObject(request.body) as unknown as AuthenticationResponseJSON;
    const record = store.get(response.id);
    if (!record || record.origin !== expectedOrigin ||
        response.response?.userHandle !== passkeyHandle(expectedOrigin, record.userId, record.profileId).toString("base64url")) {
      throttle.recordFailure(key);
      throw rejected();
    }

    let result;
    try {
      result = await verifyAuthenticationResponse({
        response, expectedChallenge: challenge.expected, expectedOrigin,
        expectedRPID: new URL(expectedOrigin).hostname,
        credential: { id: record.id, publicKey: Buffer.from(record.publicKey, "base64url"), counter: record.counter },
        requireUserVerification: true,
      });
    } catch {
      throttle.recordFailure(key);
      throw rejected();
    }
    if (!result.verified) {
      throttle.recordFailure(key);
      throw rejected();
    }

    checkProfile(record, record.userId);
    let jellyfinUser;
    try {
      jellyfinUser = await client(record.accessToken, record.deviceId).currentUser();
    } catch (error) {
      if (isUnauthorized(error)) {
        throw new ApiError(403, "passkey_jellyfin_expired", "Jellyfin revoked this sign-in. Use your password and add a new passkey.");
      }
      throw new ApiError(502, "jellyfin_unreachable", "Jellyfin could not validate your sign-in. Try again shortly.");
    }
    const jellyfinAccount = mapAuthUser(jellyfinUser);
    if (!jellyfinAccount || jellyfinAccount.id !== record.userId || jellyfinUser.Policy?.IsDisabled) {
      throw rejected();
    }
    checkProfile(record, record.userId);
    if (!store.update(record, result.authenticationInfo.newCounter)) throw rejected();

    throttle.reset(key);
    const profileId = record.profileId;
    const user = profileId ? { ...jellyfinAccount, isAdmin: false } : jellyfinAccount;
    const kind = profileId ? "profile" : user.isAdmin ? "admin" : "direct";
    const session = sessions.create(user, record.accessToken, {
      kind, profileId, deviceId: record.deviceId, passkeyId: record.id,
    });
    setSessionCookie(reply, request, config, session.cookieValue);
    return sessionPayload(config, user, kind, session.record, profileId);
  });

  api.delete("/api/auth/passkeys/:id", {
    schema: {
      operationId: "deletePasskey",
      tags: ["passkeys"],
      summary: "Remove a passkey",
      description: "Only from churn's configured origin.",
      params: Type.Object({ id: Type.String() }),
      response: {
        204: noContent("Removed, along with its sessions."),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    const expectedOrigin = requireOrigin(request, reply);
    const auth = requirePerson(request);
    const record = store.get(request.params.id);
    if (!record || record.userId !== auth.user.id || record.profileId !== auth.profileId ||
        record.origin !== expectedOrigin) {
      throw new ApiError(404, "passkey_not_found", "Passkey not found.");
    }
    await remove([record]);
    return reply.code(204).send();
  });

  return { revokeForUser: (userId: string) => remove(store.list(userId)) };
}
