import "@fastify/cookie";

import { randomUUID } from "node:crypto";

import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";

import type { AppConfig } from "../config.js";
import {
  requirePerson,
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
  DEVICE_SESSION_TTL_MS,
  sessionCredential,
  sessionExpiresAt,
  type AuthSessionKind,
  type AuthUser,
  type LoginThrottle,
  type ProfileRecord,
  type SessionRecord,
  type SessionStore,
} from "../auth.js";
import { ApiError, isUnauthorized, UpstreamError } from "../errors.js";
import {
  ChangePasswordRequest,
  ChangePasswordResponse,
  LoginRequest,
  PasswordSetupRequired,
  ProfileLoginRequest,
  ProfileSummary,
  Session,
  SignedOut,
} from "../schemas/auth.js";
import { ErrorResponse, noContent, ref } from "../schemas/common.js";
import { createJellyfinClient } from "../upstream/jellyfin.js";

export interface AuthDependencies {
  store: SessionStore;
  throttle: LoginThrottle;
}

const PASSWORD_MIN_LENGTH = 12;

/** Rules a person's self-chosen password must satisfy; shared by first set and rotation. */
function passwordProblem(password: string, previous?: string): string | undefined {
  if (previous !== undefined && password === previous) {
    return "Choose a password different from the one you signed in with";
  }
  if (password.length < PASSWORD_MIN_LENGTH) return `Use at least ${PASSWORD_MIN_LENGTH} characters`;
  if (password.length > 1024) return "Password is too long";
  if (!/[a-z]/.test(password)) return "Include a lowercase letter";
  if (!/[A-Z]/.test(password)) return "Include an uppercase letter";
  if (!/[0-9]/.test(password)) return "Include a number";
  if (!/[^A-Za-z0-9]/.test(password)) return "Include a symbol";
  return undefined;
}

export function registerAuthRoutes(
  app: FastifyInstance,
  config: AppConfig,
  deps: AuthDependencies,
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.post("/api/auth/login", {
    schema: {
      operationId: "login",
      tags: ["auth"],
      summary: "Sign in with a Jellyfin account",
      security: [],
      body: ref(LoginRequest),
      response: {
        200: ref(Session),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const body = parseLoginBody(request.body);
    const throttleKey = `${request.ip}|${body.username.toLowerCase()}`;
    const decision = deps.throttle.check(throttleKey);
    if (!decision.allowed) {
      reply.header("retry-after", String(decision.retryAfterSeconds ?? 60));
      throw new ApiError(429, "too_many_attempts", "Too many sign-in attempts. Try again later.");
    }

    const service = config.services.jellyfin;
    const deviceId = randomUUID();
    const client = createJellyfinClient(
      service,
      config.requestTimeoutMs,
      undefined,
      { deviceId },
    );
    let result;
    try {
      result = await client.authenticate(body.username, body.password);
    } catch (error) {
      if (isUnauthorized(error)) {
        deps.throttle.recordFailure(throttleKey);
        throw new ApiError(401, "invalid_credentials", "Invalid username or password");
      }
      if (error instanceof UpstreamError) {
        throw new ApiError(502, "jellyfin_unreachable", error.message);
      }
      throw error;
    }

    const user = mapAuthUser(result.User);
    if (!user || !result.AccessToken) {
      throw new ApiError(
        502,
        "jellyfin_invalid_response",
        "Jellyfin did not return a usable user session",
      );
    }

    deps.throttle.reset(throttleKey);
    const kind: AuthSessionKind = user.isAdmin ? "admin" : "direct";
    const { cookieValue, record } = deps.store.create(user, result.AccessToken, {
      kind,
      deviceId,
    });
    setSessionCookie(reply, request, config, cookieValue);
    return sessionPayload(config, user, kind, record);
  });

  api.get("/api/auth/profiles", {
    schema: {
      operationId: "listSignInProfiles",
      tags: ["auth"],
      summary: "List people who can sign in",
      security: [],
      response: {
        200: Type.Array(ref(ProfileSummary), { description: "Everyone on the sign-in screen." }),
        default: ref(ErrorResponse),
      },
    },
  }, async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return deps.store.listProfiles().map(publicProfile);
  });

  api.post("/api/auth/profile-login", {
    schema: {
      operationId: "profileLogin",
      tags: ["auth"],
      summary: "Sign in as a person",
      security: [],
      body: ref(ProfileLoginRequest),
      response: {
        200: Type.Union([ref(Session), ref(PasswordSetupRequired)], {
          description: "Signed in, or a PIN was used and a new password is needed.",
        }),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const body = parseProfileLoginBody(request.body);
    const throttleKey = `profile:${request.ip}|${body.profileId}`;
    const decision = deps.throttle.check(throttleKey);
    if (!decision.allowed) {
      reply.header("retry-after", String(decision.retryAfterSeconds ?? 60));
      throw new ApiError(429, "too_many_attempts", "Too many sign-in attempts. Try again later.");
    }

    const profile = deps.store.getProfile(body.profileId);
    if (!profile) {
      throw new ApiError(404, "profile_not_found", "Person not found");
    }

    const service = config.services.jellyfin;
    const deviceId = randomUUID();
    const client = createJellyfinClient(
      config.services.jellyfin,
      config.requestTimeoutMs,
      undefined,
      { deviceId },
    );

    let result;
    try {
      result = await client.authenticate(profile.name, body.password);
    } catch (error) {
      if (isUnauthorized(error)) {
        deps.throttle.recordFailure(throttleKey);
        throw new ApiError(401, "invalid_credentials", "Invalid name or password");
      }
      if (error instanceof UpstreamError) {
        throw new ApiError(502, "jellyfin_unreachable", error.message);
      }
      throw error;
    }
    if (!result.AccessToken) {
      throw new ApiError(
        502,
        "jellyfin_invalid_response",
        "Jellyfin did not return a usable user session",
      );
    }

    const pendingPin = profile.initialPin !== null;
    if (pendingPin && body.newPassword === undefined) {
      await bestEffortLogout(service, config.requestTimeoutMs, result.AccessToken, deviceId);
      deps.throttle.reset(throttleKey);
      return { passwordSetupRequired: true as const, profile: publicProfile(profile) };
    }
    if (!pendingPin && body.newPassword !== undefined) {
      throw new ApiError(
        400,
        "password_already_set",
        "This person already has a password",
      );
    }

    let accessToken = result.AccessToken;
    if (pendingPin && body.newPassword !== undefined) {
      const userClient = createJellyfinClient(
        service,
        config.requestTimeoutMs,
        accessToken,
        { deviceId },
      );
      try {
        await userClient.setUserPassword(profile.jellyfinUserId, body.newPassword, {
          currentPassword: body.password,
        });
      } catch (error) {
        if (isUnauthorized(error)) {
          deps.throttle.recordFailure(throttleKey);
          throw new ApiError(401, "invalid_credentials", "Invalid name or password");
        }
        if (error instanceof UpstreamError) {
          throw new ApiError(502, "jellyfin_password_failed", error.message);
        }
        throw error;
      }
      await bestEffortLogout(service, config.requestTimeoutMs, accessToken, deviceId);
      try {
        result = await client.authenticate(profile.name, body.newPassword);
      } catch (error) {
        if (error instanceof UpstreamError) {
          throw new ApiError(502, "jellyfin_password_failed", error.message);
        }
        throw error;
      }
      if (!result.AccessToken) {
        throw new ApiError(
          502,
          "jellyfin_invalid_response",
          "Jellyfin returned no token after the password change",
        );
      }
      accessToken = result.AccessToken;
      deps.store.markPasswordSet(profile.id);
    }

    deps.throttle.reset(throttleKey);
    const user: AuthUser = {
      id: profile.jellyfinUserId,
      name: profile.name,
      isAdmin: false,
    };
    const session = deps.store.create(user, accessToken, {
      kind: "profile",
      profileId: profile.id,
      deviceId,
    });
    setSessionCookie(reply, request, config, session.cookieValue);
    return sessionPayload(config, user, "profile", session.record, profile.id);
  });

  api.post("/api/auth/profile-password", {
    schema: {
      operationId: "changeProfilePassword",
      tags: ["auth"],
      summary: "Change the signed-in person's password",
      body: ref(ChangePasswordRequest),
      response: {
        200: ref(ChangePasswordResponse),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const auth = requirePerson(request);
    const profile = auth.profileId ? deps.store.getProfile(auth.profileId) : undefined;
    if (!profile) {
      throw new ApiError(403, "profile_required", "Sign in as a person to change your password");
    }

    const body = parsePasswordChangeBody(request.body);
    const problem = passwordProblem(body.newPassword, body.currentPassword);
    if (problem) {
      throw new ApiError(400, "invalid_password", problem);
    }

    const throttleKey = `profile-password:${request.ip}|${profile.id}`;
    const decision = deps.throttle.check(throttleKey);
    if (!decision.allowed) {
      reply.header("retry-after", String(decision.retryAfterSeconds ?? 60));
      throw new ApiError(429, "too_many_attempts", "Too many attempts. Try again later.");
    }

    const userClient = createJellyfinClient(
      config.services.jellyfin,
      config.requestTimeoutMs,
      auth.accessToken,
      { deviceId: auth.deviceId },
    );
    try {
      await userClient.setUserPassword(profile.jellyfinUserId, body.newPassword, {
        currentPassword: body.currentPassword,
      });
    } catch (error) {
      if (isUnauthorized(error)) {
        deps.throttle.recordFailure(throttleKey);
        throw new ApiError(401, "invalid_credentials", "The current password was incorrect");
      }
      if (error instanceof UpstreamError) {
        throw new ApiError(502, "jellyfin_password_failed", error.message);
      }
      throw error;
    }

    deps.throttle.reset(throttleKey);
    deps.store.destroyAllForUser(profile.jellyfinUserId);
    reply.clearCookie(SESSION_COOKIE_NAME, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: sessionCookieOptions(request, config.cookieSecure).secure,
    });
    return { updated: true as const };
  });

  api.post("/api/auth/logout", {
    schema: {
      operationId: "logout",
      tags: ["auth"],
      summary: "Sign out",
      security: [],
      response: {
        204: noContent("Signed out."),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    // A paired device signs out with its bearer token, which revokes only that device.
    const credential = sessionCredential(request);
    const record = credential ? deps.store.destroy(credential.value) : undefined;
    reply.clearCookie(SESSION_COOKIE_NAME, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: sessionCookieOptions(request, config.cookieSecure).secure,
    });

    if (record && !record.passkeyId) {
      const client = createJellyfinClient(
        config.services.jellyfin,
        config.requestTimeoutMs,
        record.accessToken,
        { deviceId: record.deviceId },
      );
      try {
        await client.logout(record.accessToken);
      } catch {
        // Signing out of Churn must not depend on Jellyfin being reachable.
      }
    }
    return reply.code(204).send();
  });

  api.get("/api/auth/session", {
    schema: {
      operationId: "getSession",
      tags: ["auth"],
      summary: "Get the current session",
      security: [],
      response: {
        200: Type.Union([ref(Session), ref(SignedOut)], {
          description: "The session, or that nobody is signed in.",
        }),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const credential = sessionCredential(request);
    const record = credential ? deps.store.get(credential.value) : undefined;
    if (!record) {
      return { authenticated: false as const };
    }
    return sessionPayload(
      config,
      record.user,
      record.kind,
      record,
      record.profileId,
    );
  });
}

function parseLoginBody(body: LoginRequest): LoginRequest {
  const username = body.username.trim();
  const { password } = body;
  if (!username || !password) {
    throw new ApiError(400, "invalid_request", "Username and password are required");
  }
  if (username.length > 64) {
    throw new ApiError(400, "invalid_request", "Username is too long");
  }
  if (password.length > 1024) {
    throw new ApiError(400, "invalid_request", "Password is too long");
  }
  return { username, password };
}

function parsePasswordChangeBody(body: ChangePasswordRequest): ChangePasswordRequest {
  const { currentPassword, newPassword } = body;
  if (!currentPassword || !newPassword) {
    throw new ApiError(400, "invalid_request", "Enter your current and new password");
  }
  if (currentPassword.length > 1024) {
    throw new ApiError(400, "invalid_request", "Password is too long");
  }
  return { currentPassword, newPassword };
}

function parseProfileLoginBody(body: ProfileLoginRequest): ProfileLoginRequest {
  const profileId = body.profileId.trim();
  const { password, newPassword } = body;
  if (!profileId || !password) {
    throw new ApiError(400, "invalid_request", "Person and password are required");
  }
  if (profileId.length > 64) {
    throw new ApiError(400, "invalid_request", "Invalid person");
  }
  if (password.length > 1024) {
    throw new ApiError(400, "invalid_request", "Password is too long");
  }
  if (newPassword === undefined) {
    return { profileId, password };
  }
  const problem = passwordProblem(newPassword, password);
  if (problem) {
    throw new ApiError(400, "invalid_password", problem);
  }
  return { profileId, password, newPassword };
}

function publicProfile(profile: ProfileRecord): ProfileSummary {
  return {
    id: profile.id,
    name: profile.name,
    passwordSet: profile.initialPin === null,
  };
}

export function setSessionCookie(
  reply: FastifyReply,
  request: FastifyRequest,
  config: AppConfig,
  cookieValue: string,
): void {
  reply.setCookie(
    SESSION_COOKIE_NAME,
    cookieValue,
    sessionCookieOptions(request, config.cookieSecure),
  );
}

export function sessionPayload(
  config: AppConfig,
  user: AuthUser,
  kind: AuthSessionKind,
  record: SessionRecord,
  profileId?: string,
): Session {
  return {
    authenticated: true,
    user,
    kind,
    ...(profileId ? { profileId } : {}),
    // Paired devices stay signed in far longer than browsers.
    expiresAt: new Date(
      sessionExpiresAt(record, record.kind === "device" ? DEVICE_SESSION_TTL_MS : config.sessionTtlMs),
    ).toISOString(),
  };
}

async function bestEffortLogout(
  service: AppConfig["services"]["jellyfin"],
  timeoutMs: number,
  accessToken: string,
  deviceId: string,
): Promise<void> {
  try {
    await createJellyfinClient(service, timeoutMs, accessToken, { deviceId }).logout(
      accessToken,
    );
  } catch {
    // Signing out of the probe session is best-effort.
  }
}

export function mapAuthUser(user: { Id?: string; Name?: string; Policy?: { IsAdministrator?: boolean } } | undefined): AuthUser | undefined {
  if (!user?.Id || !user.Name) {
    return undefined;
  }
  return {
    id: user.Id,
    name: user.Name,
    isAdmin: user.Policy?.IsAdministrator === true,
  };
}
