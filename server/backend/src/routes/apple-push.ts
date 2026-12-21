import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";

import { matchesTarget, type ApnsTarget } from "../apns.js";
import { requireAuth } from "../auth.js";
import { ApiError } from "../errors.js";
import type { LiveActivityPusher, LiveActivityStore } from "../live-activity-push.js";
import { ErrorResponse, model, noContent, ref, stringEnum } from "../schemas/common.js";
import type { SignInAlertStore } from "../sign-in-alerts.js";

const RegisterPush = model("RegisterPush", Type.Object({
  token: Type.String({ pattern: "^(?:[0-9a-f]{2}){8,256}$", maxLength: 512, writeOnly: true }),
  environment: stringEnum(["development", "production"]),
  bundleId: Type.String({ maxLength: 155, pattern: "^[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+$" }),
}, { additionalProperties: false }));

export function registerApplePushRoutes(app: FastifyInstance, deps: {
  target?: ApnsTarget;
  alerts: SignInAlertStore;
  activities: LiveActivityStore;
  pusher?: LiveActivityPusher;
  now?: () => number;
}) {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const now = deps.now ?? Date.now;
  for (const [path, name, description, store] of [
    ["/api/sign-in-alerts", "DeviceAlerts", "device alerts", deps.alerts],
    ["/api/live-activity", "LiveActivity", "download Live Activity updates", deps.activities],
  ] as const) {
    const common = { tags: ["notifications"], security: [{ device: [] }] };
    api.post(path, {
      schema: {
        ...common, operationId: "register" + name, summary: "Register for " + description,
        body: ref(RegisterPush),
        response: { 204: noContent("Registered"), default: ref(ErrorResponse) },
      },
    }, async (request, reply) => {
      reply.header("cache-control", "no-store");
      const auth = requireAuth(request);
      if (!deps.target) {
        const code = name === "LiveActivity" ? "live_activity_push_unavailable" : "sign_in_alerts_unavailable";
        throw new ApiError(501, code, "Apple push is disabled.");
      }
      const computer = auth.deviceKind === "computer";
      if (auth.kind !== "device" || !(auth.deviceKind === "phone" || (computer && name === "DeviceAlerts"))) {
        throw new ApiError(403, "device_only", "Pair an eligible device first.");
      }
      if (!matchesTarget(deps.target, request.body)) {
        throw new ApiError(403, "push_target_mismatch", "This app or APNs environment is not configured.");
      }
      const deviceId = auth.deviceId;
      if (store.get(deviceId)?.token !== request.body.token) {
        const record = { ...request.body, deviceId, registeredAt: now() };
        if (name === "LiveActivity") deps.activities.put(record);
        else deps.alerts.put(computer ? { ...record, vpnOnly: true } : record);
      }
      if (name === "LiveActivity") deps.pusher?.wake();
      return reply.code(204).send();
    });

    api.delete(path, {
      schema: {
        ...common, operationId: "unregister" + name, summary: "Stop " + description,
        response: { 204: noContent("Removed"), default: ref(ErrorResponse) },
      },
    }, async (request, reply) => {
      reply.header("cache-control", "no-store");
      const auth = requireAuth(request);
      if (auth.kind !== "device") throw new ApiError(403, "device_only", "Pair a device first.");
      store.remove(auth.deviceId);
      return reply.code(204).send();
    });
  }
}
