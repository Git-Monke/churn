import { createHash, randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { matchesTarget, type ApnsSender, type ApnsTarget } from "./apns.js";
import type { SignInAlertStore } from "./sign-in-alerts.js";
import type { VpnStatusResponse } from "./types.js";

export type Reading = Pick<VpnStatusResponse, "secure" | "checks" | "checkedAt">;
type Level = "clear" | "unknown" | "unsafe";
interface Options {
  stateDir: string;
  target: ApnsTarget;
  store: SignInAlertStore;
  sender: ApnsSender;
  deviceKind: (id: string) => string | undefined;
  probe: () => Promise<Reading>;
  now: () => number;
  resetSigner: () => void;
  log: (message: string) => void;
}

// Remember only digests, never a second copy of the device tokens. Each device
// retries independently. A new registration can join an ongoing incident.
export function createVpnAlerts(options: Options) {
  const file = path.join(options.stateDir, "vpn-alerts.json");
  const notified = new Map<string, Level>();
  try {
    const entries: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(entries)) throw Error();
    for (const [key, level] of entries) {
      if (typeof key === "string" && (level === "unknown" || level === "unsafe")) notified.set(key, level);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      options.log("VPN alerts: unreadable incident record");
  }
  let stopped = false;
  let misses = 0;
  let busy = false;
  let dirty = false;
  function persist() {
    if (!dirty) return;
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      writeFileSync(temp, JSON.stringify([...notified]), { flag: "wx", mode: 0o600 });
      renameSync(temp, file);
      dirty = false;
    } finally {
      rmSync(temp, { force: true });
    }
  }

  async function check() {
    if (busy || stopped) return;
    busy = true;
    try {
      if (!options.store.size()) {
        misses = 0;
        if (notified.size) {
          notified.clear();
          dirty = true;
        }
        return;
      }
      const status = await options.probe().catch(() => undefined);
      if (stopped) return;
      const now = options.now();
      const fresh = status && Math.abs(Date.parse(status.checkedAt) - now) < 120_000 ? status : undefined;
      const failures = fresh?.checks.filter((check) => !check.passed) ?? [];
      const level: Level = failures.some((check) => check.id !== "tunnel_exit")
        ? "unsafe"
        : fresh?.secure && !failures.length && new Set(fresh.checks.map((check) => check.id)).size === 5
          ? "clear"
          : "unknown";
      misses = level === "clear" ? 0 : misses + 1;
      const targets = new Map<string, ReturnType<SignInAlertStore["list"]>[number]>();
      for (const record of options.store.list()) {
        const kind = options.deviceKind(record.deviceId);
        if (!matchesTarget(options.target, record)) continue;
        if (kind !== "phone" && kind !== "computer") {
          options.store.remove(record.deviceId);
          continue;
        }
        const key = createHash("sha256")
          .update(record.bundleId + ":" + record.environment + ":" + record.token)
          .digest("hex");
        targets.set(key, record);
      }
      for (const key of notified.keys()) {
        if (!targets.has(key)) {
          notified.delete(key);
          dirty = true;
        }
      }
      // A failed isolation test pages immediately. Two missed exit checks
      // distinguish a brief reconnect or lookup failure from a lasting issue.
      if (level === "unknown" && misses < 2) return;
      const alert =
        level === "clear"
          ? { title: "Churn VPN verified again", body: "The tunnel and network protection checks passed." }
          : level === "unsafe"
            ? {
                title: "Churn VPN protection failed",
                body: "Stop downloads and check the VPN settings in Churn.",
              }
            : {
                title: "Churn can’t verify the VPN",
                body: "Hold off on downloads until Churn can verify the tunnel again.",
              };
      await Promise.all(
        [...targets].map(async ([key, record]) => {
          const previous = notified.get(key) ?? "clear";
          if (previous === level || (level === "unknown" && previous === "unsafe")) return;
          try {
            const result = await options.sender.send({
              token: record.token,
              environment: record.environment,
              headers: {
                "apns-topic": record.bundleId,
                "apns-push-type": "alert",
                "apns-priority": "10",
                "apns-collapse-id": "churn-vpn",
                "apns-expiration": String(Math.floor(now / 1000) + 3600),
              },
              payload: {
                aps: {
                  alert,
                  "thread-id": "churn-vpn",
                  ...(level === "clear" ? {} : { sound: "default", "interruption-level": "time-sensitive" }),
                },
                churnVpn: level,
              },
            });
            if (result.status === 200) {
              if (level === "clear") notified.delete(key);
              else notified.set(key, level);
              dirty = true;
            } else {
              if (
                result.status === 403 &&
                (result.reason === "ExpiredProviderToken" || result.reason === "InvalidProviderToken")
              ) {
                options.resetSigner();
              }
              const gone =
                result.status === 410 ||
                (result.status === 400 &&
                  ["BadDeviceToken", "DeviceTokenNotForTopic", "ExpiredToken", "Unregistered"].includes(
                    result.reason ?? "",
                  ));
              if (gone && options.store.get(record.deviceId) === record) {
                options.store.remove(record.deviceId);
              }
              options.log("VPN alerts: APNs rejected a push (" + result.status + ")");
            }
          } catch {
            options.log("VPN alerts: delivery failed, will retry on the next check");
          }
        }),
      );
    } finally {
      busy = false;
      persist();
    }
  }
  return {
    check,
    stop() {
      stopped = true;
    },
  };
}
