import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";

import { createActivityFeed } from "./activity-feed.js";
import { createApnsTokenSigner, createHttp2ApnsSender } from "./apns.js";
import { createLiveActivityPusher, createLiveActivityStore, type LiveActivityPusherOptions } from "./live-activity-push.js";
import { registerApplePushRoutes } from "./routes/apple-push.js";
import { createSignInAlertSender, createSignInAlertStore } from "./sign-in-alerts.js";
import { routeUrlFor } from "./api-version.js";
import {
  createLoginThrottle,
  createMemorySessionStore,
  sessionCredential,
} from "./auth.js";
import type { AppConfig } from "./config.js";
import { createPairingStore } from "./device-pairing.js";
import { registerPairingRoutes } from "./routes/pairing.js";
import { ApiError, UpstreamError } from "./errors.js";
import { createLibraryScanWatcher } from "./library-scan.js";
import { createIntroDbCache } from "./introdb-cache.js";
import { createIntroDbService } from "./introdb-warm.js";
import { createDiskShareService } from "./disk-shares.js";
import { createIndexerService } from "./indexers.js";
import { createMediaAttributionStore } from "./media-attribution.js";
import { createMediaCache } from "./media-cache.js";
import { createPasskeyOriginStore, createPasskeyStore } from "./passkey-store.js";
import { registerPasskeyRoutes } from "./routes/passkeys.js";
import { createReleaseSearchService } from "./release-search.js";
import { createReleaseEventStore } from "./release-events.js";
import { registerModels } from "./schemas/common.js";
import { registerSecurityHeaders } from "./security-headers.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerActivityRoutes } from "./routes/activity.js";
import { registerDiscoverRoutes } from "./routes/discover.js";
import { registerDiskShareRoutes } from "./routes/disk-share.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerIndexerRoutes } from "./routes/indexers.js";
import { registerLibraryRoutes } from "./routes/library.js";
import { registerMovieRoutes } from "./routes/movies.js";
import { registerPlaybackRoutes } from "./routes/playback.js";
import { registerProfileRoutes } from "./routes/profiles.js";
import { registerRequestRoutes } from "./routes/requests.js";
import { registerRequestedLibraryRoutes } from "./routes/requested.js";
import { registerSearchRoutes } from "./routes/search.js";
import { registerServiceRoutes } from "./routes/services.js";
import { registerShowRoutes } from "./routes/shows.js";
import { registerStatsRoutes } from "./routes/stats.js";
import { registerStatusRoutes } from "./routes/status.js";
import { createVpnClient } from "./upstream/vpn.js";
import { createVpnAlerts, type Reading } from "./vpn-alerts.js";
import { registerVpnRoutes } from "./routes/vpn.js";

export interface BuildServerOptions {
  logger?: boolean;
  vpnMonitor?: {
    probe: () => Promise<Reading>;
    schedule: (check: () => Promise<void>, intervalMs: number) => () => void;
  };
  push?: Partial<Pick<LiveActivityPusherOptions, "sender" | "activity" | "now" | "setTimer" | "clearTimer">>;
  /**
   * Runs before any route is registered, so the OpenAPI generator and the tests
   * can observe routes. Production never sets it.
   */
  beforeRoutes?: (app: FastifyInstance) => Promise<void> | void;
}

export async function buildServer(
  config: AppConfig,
  options: BuildServerOptions = {},
): Promise<FastifyInstance> {
  // Funnel is the only proxy in front of the app and it connects from loopback,
  // so trust forwarded headers only from there: remote clients cannot spoof
  // request.ip, and request.protocol is https under Funnel.
  const app = Fastify({
    logger: options.logger ?? false,
    trustProxy: "loopback",
    rewriteUrl: (request) => routeUrlFor(request.url ?? "/"),
    // Validate requests without rewriting them. Coercion would turn a null
    // season into season 0 and a null position into the start of the film.
    ajv: { customOptions: { coerceTypes: false, useDefaults: false, removeAdditional: false } },
  });
  // Response schemas describe what is sent; they must not change it. Fastify's
  // own serializer drops undeclared fields, turns null into 0 or "", and fails
  // the request when upstream data lacks a required field. Handler types and
  // the tests' response checker hold responses to their schemas instead.
  app.setSerializerCompiler(() => (data) => JSON.stringify(data));
  registerModels(app);
  registerSecurityHeaders(app);
  mkdirSync(config.stateDir, { recursive: true });
  const passkeyStore = createPasskeyStore(config.stateDir);
  const passkeyOriginStore = createPasskeyOriginStore(config.stateDir, config.passkeyOrigin);
  const sessionStore = createMemorySessionStore({
    ttlMs: config.sessionTtlMs,
    stateDir: config.stateDir,
    // Old-origin passkeys are kept so a domain switch can be reversed; their
    // sessions stay valid as long as the credential itself still exists.
    passkeyIsValid: (id) => passkeyStore.get(id) !== undefined,
    onWarning: (message) => app.log.warn(message),
  });
  app.decorate("sessionStore", sessionStore);
  const loginThrottle = createLoginThrottle();
  const releaseEvents = createReleaseEventStore();
  const cacheDir = resolveReleaseCacheDir(config.serverDir, (message) =>
    app.log.warn(message),
  );
  const mediaCache = createMediaCache({ cacheDir: path.join(cacheDir, "media") });
  const introDb = createIntroDbService({
    config,
    mediaCache,
    cache: createIntroDbCache({ cacheDir: path.join(cacheDir, "introdb") }),
    onWarning: (message) => app.log.warn(message),
  });
  const mediaAttribution = createMediaAttributionStore({
    stateDir: config.stateDir,
    onWarning: (message) => app.log.warn(message),
  });
  const diskShares = createDiskShareService({
    config,
    attribution: mediaAttribution,
    profiles: () => sessionStore.listProfiles(),
    onWarning: (message) => app.log.warn(message),
  });
  const releaseSearch = createReleaseSearchService(config, mediaCache, {
    cacheDir: path.join(cacheDir, "prowlarr"),
  });
  const indexers = createIndexerService(config, {
    onChanged: () => releaseSearch.markIndexersChanged(),
  });
  const libraryScan = createLibraryScanWatcher(config, {
    onWarning: (message) => app.log.warn(message),
  });
  libraryScan.start();

  const activityFeed = createActivityFeed(config);
  const storeOptions = {
    stateDir: config.stateDir,
    target: config.apns,
    onWarning: (message: string) => app.log.warn(message),
  };
  const activities = createLiveActivityStore(storeOptions);
  const alerts = createSignInAlertStore(storeOptions);
  const deviceKind = (id: string) => {
    const device = sessionStore.listDevices().find((record) => record.deviceId === id);
    if (!device || Date.now() - device.lastSeenAt >= sessionStore.ttlFor(device) ||
        (device.passkeyId && !passkeyStore.get(device.passkeyId))) return undefined;
    return device.deviceKind;
  };
  const push = (() => {
    if (!config.apns) return undefined;
    const signer = createApnsTokenSigner(config.apns);
    const sender = options.push?.sender ?? createHttp2ApnsSender(signer, config.apns);
    const shared = {
      sender,
      onProviderTokenRejected: signer.reset,
      now: options.push?.now,
      log: { info: (message: string) => app.log.info(message), warn: (message: string) => app.log.warn(message) },
    };
    const pusher = createLiveActivityPusher({
      ...shared,
      store: activities,
      activity: options.push?.activity ?? (() => activityFeed.get()),
      setTimer: options.push?.setTimer,
      clearTimer: options.push?.clearTimer,
      isDeviceActive: (id) => deviceKind(id) === "phone",
    });
    const prompts = createSignInAlertSender({
      ...shared,
      store: alerts,
      canApprove: (id) => deviceKind(id) === "phone",
    });
    return { sender, pusher, prompts, resetSigner: signer.reset };
  })();
  app.decorate("liveActivityPusher", push?.pusher);
  push?.pusher.wake();

  const pushFeatures = push ? ["live-activity-push", "sign-in-alerts"] : [];
  if (push && config.apns?.vpnAlerts) {
    pushFeatures.push("vpn-alerts");
    const monitor = createVpnAlerts({
      target: config.apns,
      stateDir: config.stateDir,
      store: alerts,
      sender: push.sender,
      resetSigner: push.resetSigner,
      deviceKind,
      probe: options.vpnMonitor?.probe ?? createVpnClient(config.vpn).getStatus,
      now: options.push?.now ?? Date.now,
      log: (message) => app.log.warn(message),
    });
    const check = () => monitor.check().catch(() => { app.log.error("VPN alert check failed"); });
    let cancel: (() => void) | undefined;
    app.addHook("onReady", async () => {
      const intervalMs = 120_000;
      if (options.vpnMonitor) {
        cancel = options.vpnMonitor.schedule(check, intervalMs);
      } else {
        const timer = setInterval(check, intervalMs);
        timer.unref();
        cancel = () => clearInterval(timer);
      }
      void check();
    });
    app.addHook("onClose", async () => {
      cancel?.();
      monitor.stop();
    });
  }

  app.addHook("onClose", async () => {
    push?.pusher.stop();
    push?.sender.close();
    libraryScan.stop();
    await sessionStore.close();
  });

  app.setErrorHandler<FastifyError>((error, request, reply) => {
    if (error instanceof ApiError) {
      return reply
        .code(error.statusCode)
        .send({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof UpstreamError) {
      return reply
        .code(502)
        .send({ error: { code: "upstream_error", message: error.message } });
    }
    const status = error.statusCode ?? 500;
    if (error.validation || (status >= 400 && status < 500)) {
      // The request never reached its handler: it did not match the route's
      // schema, or Fastify could not read the body.
      const readable = error.validation || error.code?.startsWith("FST_");
      return reply
        .code(error.validation ? 400 : status)
        .header("cache-control", "no-store")
        .send({
          error: {
            code: "invalid_request",
            message: readable ? error.message : "The request could not be read",
          },
        });
    }
    request.log.error({ err: error }, "request failed");
    return reply
      .code(500)
      .send({ error: { code: "internal_error", message: "Internal server error" } });
  });

  await app.register(cookie);

  const isPublicApi = (method: string, pathname: string): boolean => {
    if (method === "GET" && (pathname === "/api/health" || pathname === "/api/meta")) {
      return true;
    }
    // A device that isn't paired yet starts pairing and polls with its own token.
    if (method === "POST" && pathname === "/api/tv/pair/start") {
      return true;
    }
    if (method === "GET" && /^\/api\/tv\/pair\/[^/]+(\/preview)?$/.test(pathname)) {
      return true;
    }
    if (method === "POST" && pathname === "/api/auth/login") {
      return true;
    }
    if (method === "POST" && pathname === "/api/auth/logout") {
      return true;
    }
    if (method === "GET" && pathname === "/api/auth/session") {
      return true;
    }
    if (method === "GET" && pathname === "/api/auth/passkeys/available") {
      return true;
    }
    if (method === "POST" && (
      pathname === "/api/auth/passkeys/authenticate/options" ||
      pathname === "/api/auth/passkeys/authenticate/verify" ||
      pathname === "/api/auth/passkeys/register/options" ||
      pathname === "/api/auth/passkeys/register/verify" ||
      pathname === "/api/auth/passkeys/register/cancel"
    )) {
      return true;
    }
    if (method === "GET" && pathname === "/api/auth/profiles") {
      return true;
    }
    if (method === "POST" && pathname === "/api/auth/profile-login") {
      return true;
    }
    return false;
  };
  app.decorateRequest("auth", null);
  app.addHook("onRequest", async (request, reply) => {
    const pathname = request.url.split("?")[0] ?? request.url;
    if (!pathname.startsWith("/api/")) {
      return;
    }

    if (
      request.method !== "GET" &&
      request.method !== "HEAD" &&
      request.method !== "OPTIONS" &&
      isCrossOriginRequest(request)
    ) {
      reply.header("cache-control", "no-store");
      return reply.code(403).send({
        error: { code: "cross_origin_request", message: "Cross-origin request rejected" },
      });
    }

    if (isPublicApi(request.method, pathname)) {
      return;
    }

    const credential = sessionCredential(request);
    const record = credential ? sessionStore.get(credential.value) : undefined;
    if (!record || !credential) {
      reply.header("cache-control", "no-store");
      // A device whose token was revoked or expired needs pairing again, not a password.
      return reply.code(401).send({
        error:
          credential?.via === "bearer"
            ? { code: "device_not_paired", message: "This device isn't paired any more. Pair it again." }
            : { code: "unauthenticated", message: "Sign in to continue" },
      });
    }
    const cookieValue = credential.value;
    request.auth = {
      user: record.user,
      accessToken: record.accessToken,
      sessionId: cookieValue,
      deviceId: record.deviceId,
      kind: record.kind,
      ...(record.deviceKind !== undefined ? { deviceKind: record.deviceKind } : {}),
      profileId: record.profileId,
      destroySession: () => sessionStore.destroy(cookieValue),
    };
  });

  await options.beforeRoutes?.(app);

  registerHealthRoutes(app, pushFeatures);
  registerAuthRoutes(app, config, { store: sessionStore, throttle: loginThrottle });
  const passkeys = registerPasskeyRoutes(app, config, passkeyStore, passkeyOriginStore, sessionStore, loginThrottle);
  registerProfileRoutes(app, config, {
    store: sessionStore,
    revokePasskeys: passkeys.revokeForUser,
    diskShares,
  });
  registerDiskShareRoutes(app, { service: diskShares, sessions: sessionStore });
  registerIndexerRoutes(app, indexers);
  registerStatusRoutes(app, config);
  registerStatsRoutes(app, config);
  registerVpnRoutes(app, config);
  registerLibraryRoutes(app, config, releaseSearch, mediaAttribution);
  registerPlaybackRoutes(app, config, introDb);
  registerRequestedLibraryRoutes(app, config, mediaCache, releaseSearch, mediaAttribution);
  registerMovieRoutes(app, config, releaseSearch, diskShares, mediaAttribution);
  registerSearchRoutes(app, config);
  registerDiscoverRoutes(app, config);
  registerRequestRoutes(app, config, mediaCache, releaseSearch, mediaAttribution);
  registerActivityRoutes(app, activityFeed, releaseEvents);
  registerShowRoutes(app, config, releaseSearch, introDb, diskShares, mediaAttribution);
  registerServiceRoutes(app, config);
  registerPairingRoutes(app, config, {
    store: sessionStore, pairings: createPairingStore(), onWaiting: push?.prompts.deviceWaiting,
  });
  registerApplePushRoutes(app, {
    target: config.apns, alerts, activities, pusher: push?.pusher, now: options.push?.now,
  });

  const hasFrontend = existsSync(path.join(config.frontendDist, "index.html"));
  if (hasFrontend) {
    await app.register(fastifyStatic, {
      root: config.frontendDist,
      wildcard: false,
    });
  } else {
    app.log.warn(`frontend build not found at ${config.frontendDist}; run npm run build`);
  }

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith("/api/")) {
      return reply
        .code(404)
        .send({ error: { code: "not_found", message: "API route not found" } });
    }
    if (!hasFrontend) {
      return reply.code(503).send({
        error: {
          code: "frontend_not_built",
          message: "Frontend not built. Run npm run build in server/.",
        },
      });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return reply
        .code(404)
        .send({ error: { code: "not_found", message: "Not found" } });
    }
    return reply.sendFile("index.html");
  });

  return app;
}

/**
 * `server/cache` belongs to the Jellyfin container and can be root-owned on an
 * installed stack. Prefer it, then the `.churn-cache` volume, and only then a
 * temporary directory — which loses the cache on every restart, so say so.
 */
function resolveReleaseCacheDir(
  serverDir: string,
  warn: (message: string) => void,
): string {
  const persistent = [
    path.join(serverDir, "cache", "releases"),
    path.join(serverDir, ".churn-cache", "releases"),
  ];
  for (const directory of persistent) {
    try {
      mkdirSync(directory, { recursive: true });
      accessSync(directory, constants.W_OK);
      return directory;
    } catch {
      // Try the next writable location.
    }
  }

  const fallback = path.join(tmpdir(), "churn-releases");
  try {
    mkdirSync(fallback, { recursive: true });
  } catch {
    // Reported by the callers that fail to write into it.
  }
  warn(
    `release cache: none of ${persistent.join(", ")} is writable; using ${fallback}, which does not survive a restart (cached IntroDB segments, series metadata and release searches are lost)`,
  );
  return fallback;
}

function isCrossOriginRequest(request: {
  headers: {
    origin?: string;
    "sec-fetch-site"?: string;
    host?: string;
    "x-forwarded-host"?: string;
    forwarded?: string;
  };
}): boolean {
  const origin = request.headers.origin;
  if (origin) {
    try {
      return !requestHosts(request).includes(new URL(origin).host);
    } catch {
      return true;
    }
  }
  const fetchSite = request.headers["sec-fetch-site"];
  return typeof fetchSite === "string" && fetchSite !== "same-origin" && fetchSite !== "none";
}

/** Hosts the browser may have used, including the reverse-proxy public host. */
function requestHosts(request: {
  headers: { host?: string; "x-forwarded-host"?: string; forwarded?: string };
}): string[] {
  const hosts = new Set<string>();
  const add = (value: string | undefined) => {
    const host = value?.split(",")[0]?.trim();
    if (host) {
      hosts.add(host);
    }
  };
  if (request.headers.host) {
    add(request.headers.host);
  }
  if (typeof request.headers["x-forwarded-host"] === "string") {
    add(request.headers["x-forwarded-host"]);
  }
  const forwarded = request.headers.forwarded;
  if (typeof forwarded === "string") {
    const match = forwarded.match(/(?:^|;)\s*host="?([^";,]+)"?/i);
    if (match?.[1]) {
      add(match[1]);
    }
  }
  return [...hosts];
}
