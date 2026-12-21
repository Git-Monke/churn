import type { ApnsSender } from "./apns.js";
import { createPushStore, type PushRegistration, type StoreOptions } from "./push-store.js";
import type { DeviceKind } from "./types.js";

interface SignInAlertRegistration extends PushRegistration {
  /** The Mac handles nearby pairing locally. */
  vpnOnly?: boolean;
}

const DEAD_TOKEN_REASONS = new Set(["BadDeviceToken", "DeviceTokenNotForTopic", "ExpiredToken", "Unregistered"]);

export function createSignInAlertStore(options: StoreOptions) {
  return createPushStore<SignInAlertRegistration>("sign-in-alerts.json", options);
}

export type SignInAlertStore = ReturnType<typeof createSignInAlertStore>;

export interface SignInAlertSenderOptions {
  store: SignInAlertStore;
  sender: ApnsSender;
  /** Whether a device is still signed in and may approve; others are skipped and forgotten. */
  canApprove: (deviceId: string) => boolean;
  /** Called when APNs rejects the provider token, so it is signed again. */
  onProviderTokenRejected?: () => void;
  log?: { info: (message: string) => void; warn: (message: string) => void };
  /**
   * At most this many alerts in this window, across every pairing. Starting
   * a pairing needs no sign-in, so this keeps anyone who can reach Churn
   * from buzzing every phone over and over. Default: 3 a minute.
   */
  limit?: { alerts: number; perMs: number };
  now?: () => number;
}

/** Sends "Sign in <device>?" to every registered phone that may approve it. */
export function createSignInAlertSender(options: SignInAlertSenderOptions) {
  const { store, sender } = options;
  const log = options.log ?? { info: () => {}, warn: () => {} };
  const limit = options.limit ?? { alerts: 3, perMs: 60_000 };
  const now = options.now ?? Date.now;
  let sentAt: number[] = [];

  return {
    async deviceWaiting(pairing: { code: string; deviceName: string; expiresAt: number; deviceKind: DeviceKind }): Promise<void> {
      const records = store.list().filter((record) => !record.vpnOnly);
      if (records.length === 0) return;
      const at = now();
      sentAt = sentAt.filter((time) => at - time < limit.perMs);
      if (sentAt.length >= limit.alerts) {
        log.warn(`sign-in alerts: rate limited, ${limit.alerts} sent in the last ${limit.perMs / 1000}s`);
        return;
      }
      sentAt.push(at);
      await Promise.all(
        records.map(async (record) => {
          if (!options.canApprove(record.deviceId)) {
            store.remove(record.deviceId);
            return;
          }
          try {
            const result = await sender.send({
              environment: record.environment,
              token: record.token,
              headers: {
                "apns-push-type": "alert",
                "apns-topic": record.bundleId,
                "apns-priority": "10",
                // Useless once the code has expired; one alert per code.
                "apns-expiration": String(Math.floor(pairing.expiresAt / 1000)),
                "apns-collapse-id": `churn-sign-in-${pairing.code}`,
              },
              payload: {
                aps: {
                  alert: {
                    title: `Sign in ${pairing.deviceName}?`,
                    // The name is whatever the device says; the code on the screen is what counts.
                    body: `Allow it only if your ${pairing.deviceKind === "tv" ? "TV" : "screen"} shows the code ${pairing.code}.`,
                  },
                  sound: "default",
                  "thread-id": "churn-sign-in",
                  // The app's Sign In and Don't Allow buttons, which need the phone unlocked.
                  category: "CHURN_SIGN_IN",
                },
                churnSignIn: { code: pairing.code, deviceName: pairing.deviceName },
              },
            });
            if (result.status >= 200 && result.status < 300) return;
            if (result.status === 410 || (result.status === 400 && DEAD_TOKEN_REASONS.has(result.reason ?? ""))) {
              log.info(`sign-in alerts: removing invalid device token`);
              if (store.get(record.deviceId)?.token === record.token) store.remove(record.deviceId);
              return;
            }
            if (result.status === 403 && (result.reason === "ExpiredProviderToken" || result.reason === "InvalidProviderToken")) {
              options.onProviderTokenRejected?.();
            }
            log.warn(`sign-in alerts: APNs returned ${result.status}`);
          } catch {
            log.warn("sign-in alert delivery failed");
          }
        }),
      );
    },
  };
}

export type SignInAlertSender = ReturnType<typeof createSignInAlertSender>;
