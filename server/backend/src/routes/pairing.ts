import { randomUUID } from "node:crypto";

import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { Type } from "typebox";
import type { FastifyInstance, FastifyRequest } from "fastify";

import {
  createLoginThrottle,
  requireAuth,
  requirePerson,
  sessionExpiresAt,
  type AuthContext,
  type SessionRecord,
  type SessionStore,
} from "../auth.js";
import type { AppConfig } from "../config.js";
import { cleanDeviceName, isPairingCode, type Pairing, type PairingStore } from "../device-pairing.js";
import { ApiError, UpstreamError } from "../errors.js";
import { ErrorResponse, noContent, ref } from "../schemas/common.js";
import {
  PairingStartRequest,
  type PairedDevice,
  PairedDevicesResponse,
  PairingApproveResponse,
  PairingDetailsResponse,
  PairingPreviewResponse,
  PairingStartResponse,
  PairingStatusResponse,
  WaitingPairingsResponse,
} from "../schemas/pairing.js";
import { createJellyfinClient } from "../upstream/jellyfin.js";

const POLL_INTERVAL_SECONDS = 3;
/** Pairing starts per address in the throttle window, approved or not. */
const MAX_STARTS = 20;

/**
 * Device pairing (`churn-6nfv`): a TV shows a code, someone signed in
 * approves it in the dashboard, and the TV gets a token of its own.
 *
 * A paired phone or Mac may approve too (never a TV): the Churn app lists the devices
 * waiting (`/api/tv/pairings/waiting`) and asks its person, after Face ID or
 * Touch ID, to allow one. It approves as that person, with its own session.
 *
 * The TV's Jellyfin session comes from Jellyfin's Quick Connect, authorized
 * as the person approving, so it is separate from theirs: signing out on the
 * phone leaves the TV signed in, and revoking the TV leaves the phone alone.
 */
export function registerPairingRoutes(
  app: FastifyInstance,
  config: AppConfig,
  deps: {
    store: SessionStore;
    pairings: PairingStore;
    onWaiting?: (pairing: Pairing) => Promise<void>;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const codeParams = Type.Object({ code: Type.String({ maxLength: 32 }) });
  const pollHeaders = Type.Object({ "x-churn-pair-token": Type.String() });
  const startThrottle = createLoginThrottle({ maxFailures: MAX_STARTS });
  const jellyfin = config.services.jellyfin;

  api.post("/api/tv/pair/start", {
    schema: {
      operationId: "startPairing",
      tags: ["pairing"],
      summary: "Start a device sign-in",
      security: [],
      body: ref(PairingStartRequest),
      response: { 200: ref(PairingStartResponse), default: ref(ErrorResponse) },
    },
  }, async (request, reply): Promise<PairingStartResponse> => {
    reply.header("cache-control", "no-store");
    const decision = startThrottle.check(request.ip);
    if (!decision.allowed) {
      reply.header("retry-after", String(decision.retryAfterSeconds ?? 60));
      throw new ApiError(429, "too_many_requests", "Too many pairing attempts. Try again later.");
    }
    startThrottle.recordFailure(request.ip);
    const deviceName = cleanDeviceName(request.body.deviceName);
    const deviceKind = request.body.deviceKind ?? "tv";
    if (!deviceName) {
      throw new ApiError(400, "invalid_request", "Give the device a name, such as \"Living Room TV\"");
    }
    if (!jellyfin.apiKey) {
      throw new ApiError(503, "jellyfin_unconfigured", "Jellyfin isn't set up yet");
    }

    const deviceId = `churn-tv-${randomUUID()}`;
    const client = createJellyfinClient(jellyfin, config.requestTimeoutMs, undefined, { deviceId, deviceName });
    let quickConnect;
    try {
      if (!(await client.isQuickConnectEnabled())) {
        throw quickConnectOff();
      }
      quickConnect = await client.initiateQuickConnect();
    } catch (error) {
      throw jellyfinError(error);
    }
    if (!quickConnect.Code || !quickConnect.Secret) {
      throw new ApiError(502, "jellyfin_invalid_response", "Jellyfin didn't start a Quick Connect sign-in");
    }
    const created = deps.pairings.create({
      deviceName,
      deviceKind,
      deviceId,
      quickConnectCode: quickConnect.Code,
      quickConnectSecret: quickConnect.Secret,
    });
    if (!created) {
      throw new ApiError(429, "too_many_requests", "Too many devices are waiting to pair. Try again in a few minutes.");
    }
    if (deviceKind === "tv" || request.body.askPhones) {
      void deps.onWaiting?.(created.pairing).catch(() => app.log.warn("Sign-in alert failed"));
    }
    return {
      code: created.pairing.code,
      pollToken: created.pollToken,
      expiresAt: new Date(created.pairing.expiresAt).toISOString(),
      approvePath: `/#/pair?code=${created.pairing.code}`,
      signInPath: `/#/sign-in-device?code=${created.pairing.code}`,
      pollIntervalSeconds: POLL_INTERVAL_SECONDS,
    };
  });

  api.get("/api/tv/pair/:code", {
    schema: {
      operationId: "pollPairing",
      tags: ["pairing"],
      summary: "Collect a device session once",
      security: [],
      params: codeParams,
      headers: pollHeaders,
      response: { 200: ref(PairingStatusResponse), default: ref(ErrorResponse) },
    },
  }, async (request, reply): Promise<PairingStatusResponse> => {
    reply.header("cache-control", "no-store");
    const pollToken = request.headers["x-churn-pair-token"];
    const pairing =
      typeof pollToken === "string" ? deps.pairings.getForDevice(request.params.code, pollToken) : undefined;
    if (!pairing) throw notFound();
    if (pairing.status === "pending") return { status: "pending" };
    deps.pairings.delete(pairing.code);
    if (pairing.status === "denied" || !pairing.issued) return { status: "denied" };
    return {
      status: "approved",
      token: pairing.issued.token,
      user: pairing.issued.user,
      expiresAt: new Date(pairing.issued.expiresAt).toISOString(),
    };
  });

  // The device's own sign-in page shows which device it is signing in. It
  // holds the poll token, as the device does, but this only looks: unlike
  // polling, it never collects the token, so the device still gets it.
  api.get("/api/tv/pair/:code/preview", {
    schema: {
      operationId: "previewPairing",
      tags: ["pairing"],
      summary: "Preview a sign-in without collecting the session",
      security: [],
      params: codeParams,
      headers: pollHeaders,
      response: { 200: ref(PairingPreviewResponse), default: ref(ErrorResponse) },
    },
  }, async (request, reply): Promise<PairingPreviewResponse> => {
    reply.header("cache-control", "no-store");
    const pollToken = request.headers["x-churn-pair-token"];
    const pairing =
      typeof pollToken === "string" ? deps.pairings.getForDevice(request.params.code, pollToken) : undefined;
    if (!pairing) throw notFound();
    return {
      deviceName: pairing.deviceName,
      status: pairing.status,
      expiresAt: new Date(pairing.expiresAt).toISOString(),
    };
  });

  api.get("/api/tv/pair/:code/details", {
    schema: {
      operationId: "getPairingDetails",
      tags: ["pairing"],
      summary: "Inspect a code before approving",
      params: codeParams,
      response: { 200: ref(PairingDetailsResponse), default: ref(ErrorResponse) },
    },
  }, async (request, reply): Promise<PairingDetailsResponse> => {
    reply.header("cache-control", "no-store");
    requirePerson(request);
    const pairing = findPairing(deps.pairings, request.params.code);
    return {
      code: pairing.code,
      deviceName: pairing.deviceName,
      status: pairing.status,
      expiresAt: new Date(pairing.expiresAt).toISOString(),
    };
  });

  // Devices waiting to be signed in, for a signed-in app to offer to approve.
  // Not under /api/tv/pair/: a code goes there, and those paths are public.
  api.get("/api/tv/pairings/waiting", {
    schema: {
      operationId: "getWaitingPairings",
      tags: ["pairing"],
      summary: "List pending requests for approval",
      response: { 200: ref(WaitingPairingsResponse), default: ref(ErrorResponse) },
    },
  }, async (request, reply): Promise<WaitingPairingsResponse> => {
    reply.header("cache-control", "no-store");
    requireApprover(request);
    return {
      pairings: deps.pairings.listPending().map((pairing) => ({
        code: pairing.code,
        deviceName: pairing.deviceName,
        expiresAt: new Date(pairing.expiresAt).toISOString(),
      })),
    };
  });

  api.post("/api/tv/pair/:code/approve", {
    schema: {
      operationId: "approvePairing",
      tags: ["pairing"],
      summary: "Approve a device as the current user",
      params: codeParams,
      response: { 200: ref(PairingApproveResponse), default: ref(ErrorResponse) },
    },
  }, async (request, reply): Promise<PairingApproveResponse> => {
    reply.header("cache-control", "no-store");
    // A person in the dashboard, or a paired phone or Mac signing in a TV.
    const auth = requireApprover(request);
    const pairing = findPairing(deps.pairings, request.params.code);
    if (pairing.status !== "pending") throw alreadyDecided();

    let accessToken: string;
    try {
      const asApprover = createJellyfinClient(jellyfin, config.requestTimeoutMs, auth.accessToken, {
        deviceId: auth.deviceId,
      });
      if (!(await asApprover.authorizeQuickConnect(pairing.quickConnectCode, auth.user.id))) {
        throw new ApiError(502, "pairing_failed", "Jellyfin didn't accept the pairing. Start again on the TV.");
      }
      const asDevice = createJellyfinClient(jellyfin, config.requestTimeoutMs, undefined, {
        deviceId: pairing.deviceId,
        deviceName: pairing.deviceName,
      });
      const result = await asDevice.authenticateWithQuickConnect(pairing.quickConnectSecret);
      if (!result.AccessToken || result.User?.Id !== auth.user.id) {
        throw new ApiError(502, "pairing_failed", "Jellyfin didn't sign the device in. Start again on the TV.");
      }
      accessToken = result.AccessToken;
    } catch (error) {
      throw jellyfinError(error);
    }

    // Check again after the upstream round trips. Another decision, an
    // expired code or a revoked approver invalidates this request.
    if (deps.pairings.get(pairing.code) !== pairing || !deps.store.get(auth.sessionId)) {
      throw notFound();
    }
    if (pairing.status !== "pending") throw alreadyDecided();
    const session = deps.store.create(auth.user, accessToken, {
      kind: "device",
      deviceId: pairing.deviceId,
      deviceName: pairing.deviceName,
      deviceKind: pairing.deviceKind,
      // Revoking the approving device revokes this one too.
      ...(auth.kind === "device" ? { approvedBy: auth.deviceId } : {}),
      ...(auth.profileId ? { profileId: auth.profileId } : {}),
    });
    pairing.status = "approved";
    pairing.issued = {
      token: session.cookieValue,
      user: auth.user,
      expiresAt: sessionExpiresAt(session.record, deps.store.ttlFor(session.record)),
    };
    return { status: "approved", device: deviceSummary(session.record) };
  });

  api.post("/api/tv/pair/:code/deny", {
    schema: {
      operationId: "denyPairing",
      tags: ["pairing"],
      summary: "Decline a device sign-in",
      params: codeParams,
      response: { 204: noContent("Done."), default: ref(ErrorResponse) },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    requireApprover(request);
    const pairing = findPairing(deps.pairings, request.params.code);
    if (pairing.status !== "pending") throw alreadyDecided();
    pairing.status = "denied";
    return reply.code(204).send();
  });

  api.get("/api/tv/devices", {
    schema: {
      operationId: "getPairedDevices",
      tags: ["pairing"],
      summary: "List paired devices",
      response: { 200: ref(PairedDevicesResponse), default: ref(ErrorResponse) },
    },
  }, async (request, reply): Promise<PairedDevicesResponse> => {
    reply.header("cache-control", "no-store");
    const auth = requirePerson(request);
    const devices = deps.store
      .listDevices()
      .filter((record) => auth.user.isAdmin || record.user.id === auth.user.id)
      .map(deviceSummary);
    return { devices };
  });

  api.delete("/api/tv/devices/:id", {
    schema: {
      operationId: "revokePairedDevice",
      tags: ["pairing"],
      summary: "Revoke a device and its approved sessions",
      params: Type.Object({ id: Type.String() }),
      response: { 204: noContent("Done."), default: ref(ErrorResponse) },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const auth = requirePerson(request);
    const target = deps.store.listDevices().find((record) => record.deviceId === request.params.id);
    if (!target || (!auth.user.isAdmin && target.user.id !== auth.user.id)) {
      throw new ApiError(404, "device_not_found", "No such paired device");
    }
    // The device, and every device it signed in, and so on.
    const revoked: SessionRecord[] = [];
    const queue = [target.deviceId];
    while (queue.length > 0) {
      const record = deps.store.destroyDevice(queue.shift()!);
      if (!record) continue;
      revoked.push(record);
      for (const signedIn of deps.store.listDevices()) {
        if (signedIn.approvedBy === record.deviceId) queue.push(signedIn.deviceId);
      }
    }
    for (const record of revoked) {
      try {
        await createJellyfinClient(jellyfin, config.requestTimeoutMs, record.accessToken, {
          deviceId: record.deviceId,
        }).logout(record.accessToken);
      } catch {
        // Revoking in churn must not depend on Jellyfin being reachable.
      }
    }
    return reply.code(204).send();
  });
}

/**
 * Signs in other devices: a person in the dashboard, or a paired phone or
 * computer. A TV can't, and neither can a device paired before Churn asked
 * what sort it was.
 */
function requireApprover(request: FastifyRequest): AuthContext {
  const auth = requireAuth(request);
  if (auth.kind === "device" && auth.deviceKind !== "phone" && auth.deviceKind !== "computer") {
    throw new ApiError(403, "forbidden", "Sign in other devices from a phone, a computer or the dashboard");
  }
  return auth;
}

function findPairing(pairings: PairingStore, code: string): Pairing {
  const pairing = isPairingCode(code) ? pairings.get(code) : undefined;
  if (!pairing) throw notFound();
  return pairing;
}

function deviceSummary(record: SessionRecord): PairedDevice {
  return {
    id: record.deviceId,
    name: record.deviceName ?? "Paired device",
    user: { id: record.user.id, name: record.user.name },
    pairedAt: new Date(record.createdAt).toISOString(),
    lastSeenAt: new Date(record.lastSeenAt).toISOString(),
  };
}

function notFound(): ApiError {
  return new ApiError(404, "pairing_not_found", "That code has expired or doesn't exist. Start pairing again on the TV.");
}

function alreadyDecided(): ApiError {
  return new ApiError(409, "pairing_already_decided", "That device has already been approved or denied.");
}

function quickConnectOff(): ApiError {
  return new ApiError(
    409,
    "quick_connect_disabled",
    "Turn on Quick Connect in Jellyfin (Dashboard → General) to pair devices.",
  );
}

function jellyfinError(error: unknown): unknown {
  if (error instanceof ApiError) return error;
  if (error instanceof UpstreamError) {
    if (error.status === 401 || error.status === 403) return quickConnectOff();
    return new ApiError(502, "jellyfin_unreachable", error.message);
  }
  return error;
}
