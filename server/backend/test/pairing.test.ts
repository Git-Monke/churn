import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { onTestFinished, describe, expect, it, vi } from "vitest";

import { createMemorySessionStore } from "../src/auth.js";
import type { AppConfig } from "../src/config.js";
import {
  cleanDeviceName,
  createPairingStore,
  generatePairingCode,
  isPairingCode,
  normalizeCode,
} from "../src/device-pairing.js";
import { buildServer as createServer } from "./support/build-server.js";
import { loadConfig } from "../src/config.js";

async function buildServer(config: AppConfig) {
  const app = await createServer(config);
  onTestFinished(async () => { await app.close(); });
  return app;
}

/** A config whose state lives in a temporary directory of this test's own. */
function makeConfig(): AppConfig {
  const serverDir = mkdtempSync(path.join(tmpdir(), "churn-pairing-"));
  onTestFinished(() => rmSync(serverDir, { recursive: true, force: true }));
  const config = loadConfig({ serverDir, env: {}, readDotEnv: false, detectLan: () => undefined });
  config.services.jellyfin.url = "http://jellyfin.test:8096";
  config.services.jellyfin.apiKey = "jellyfin-key";
  return config;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const admin = { Id: "user-1", Name: "Ada", Policy: { IsAdministrator: true } };

interface FakeJellyfin {
  quickConnectEnabled: boolean;
  authorized: Set<string>;
  loggedOut: string[];
  /** Device names Jellyfin saw on Quick Connect requests. */
  deviceHeaders: string[];
}

/** A Jellyfin that does password sign-in and Quick Connect, and records sign-outs. */
function installJellyfin(): FakeJellyfin {
  const fake: FakeJellyfin = { quickConnectEnabled: true, authorized: new Set(), loggedOut: [], deviceHeaders: [] };
  let next = 0;
  const secrets = new Map<string, string>();
  onTestFinished(() => { vi.unstubAllGlobals(); });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      if (url.pathname === "/Users/AuthenticateByName") {
        return jsonResponse({ AccessToken: "browser-token", User: admin });
      }
      if (url.pathname === "/QuickConnect/Enabled") return jsonResponse(fake.quickConnectEnabled);
      if (url.pathname === "/QuickConnect/Initiate") {
        if (!fake.quickConnectEnabled) return jsonResponse({}, 401);
        fake.deviceHeaders.push(headers.get("x-emby-device-name") ?? "");
        next += 1;
        secrets.set(`QC${next}`, `secret-${next}`);
        return jsonResponse({ Code: `QC${next}`, Secret: `secret-${next}`, Authenticated: false });
      }
      if (url.pathname === "/QuickConnect/Authorize") {
        // Authorized as the person approving, with their own token: the
        // browser's, or a paired app's own device session.
        const token = headers.get("x-emby-token") ?? "";
        const approver = token === "browser-token" || token.startsWith("device-token-for-");
        if (!approver || url.searchParams.get("userId") !== admin.Id) {
          return jsonResponse({}, 401);
        }
        fake.authorized.add(url.searchParams.get("code") ?? "");
        return jsonResponse(true);
      }
      if (url.pathname === "/Users/AuthenticateWithQuickConnect") {
        const secret = (JSON.parse(String(init?.body)) as { Secret: string }).Secret;
        const code = [...secrets].find(([, value]) => value === secret)?.[0];
        if (!code || !fake.authorized.has(code)) return jsonResponse({}, 401);
        return jsonResponse({ AccessToken: `device-token-for-${code}`, User: admin });
      }
      if (url.pathname === "/Sessions/Logout") {
        fake.loggedOut.push(headers.get("x-emby-token") ?? "");
        return new Response(null, { status: 204 });
      }
      return jsonResponse({}, 404);
    }),
  );
  return fake;
}

async function signIn(app: Awaited<ReturnType<typeof buildServer>>): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "Ada", password: "secret" },
  });
  expect(response.statusCode).toBe(200);
  const header = response.headers["set-cookie"];
  return (Array.isArray(header) ? header[0] : header)!.split(";")[0]!;
}

async function startPairing(
  app: Awaited<ReturnType<typeof buildServer>>,
  deviceName = "Living Room TV",
  deviceKind?: string,
) {
  const payload = deviceKind === undefined ? { deviceName } : { deviceName, deviceKind };
  const response = await app.inject({ method: "POST", url: "/api/v1/tv/pair/start", payload });
  expect(response.statusCode).toBe(200);
  return response.json() as { code: string; pollToken: string; approvePath: string; signInPath: string; pollIntervalSeconds: number };
}

describe("pairing codes", () => {
  it("are six easy-to-read characters, accepted however they are typed", () => {
    for (let index = 0; index < 200; index += 1) {
      const code = generatePairingCode();
      expect(code).toMatch(/^[A-HJKMNP-Z2-9]{6}$/);
      expect(isPairingCode(code.toLowerCase())).toBe(true);
    }
    expect(normalizeCode("ab-c d2e")).toBe("ABCD2E");
    expect(isPairingCode("ABC0EF")).toBe(false);
    expect(isPairingCode("ABCDE")).toBe(false);
  });

  it("expire, and only the device's own token can poll them", () => {
    let now = 1_000;
    const store = createPairingStore({ now: () => now, ttlMs: 60_000 });
    const created = store.create({ deviceName: "TV", deviceKind: "tv", deviceId: "d1", quickConnectCode: "Q", quickConnectSecret: "S" })!;
    expect(store.getForDevice(created.pairing.code, created.pollToken)).toBeDefined();
    expect(store.getForDevice(created.pairing.code, "someone-else")).toBeUndefined();
    expect(store.get(created.pairing.code.toLowerCase())).toBeDefined();
    now += 60_000;
    expect(store.get(created.pairing.code)).toBeUndefined();
  });
});

describe("device names", () => {
  it("drop quotes and control characters, so they are safe inside Jellyfin's header", () => {
    expect(cleanDeviceName('Living "Room"\r\nTV\\')).toBe("Living Room TV");
    expect(cleanDeviceName("  Bedroom   Apple TV ")).toBe("Bedroom Apple TV");
    expect(cleanDeviceName("x".repeat(100))).toHaveLength(60);
    expect(cleanDeviceName("\n\t")).toBeUndefined();
    expect(cleanDeviceName(42)).toBeUndefined();
  });
});

/** Pairs a device from the dashboard and returns its token. */
async function pairFromDashboard(
  app: Awaited<ReturnType<typeof buildServer>>,
  cookie: string,
  deviceName: string,
  deviceKind?: string,
): Promise<string> {
  const started = await startPairing(app, deviceName, deviceKind);
  await app.inject({ method: "POST", url: `/api/tv/pair/${started.code}/approve`, headers: { cookie } });
  const delivered = await app.inject({
    method: "GET",
    url: `/api/tv/pair/${started.code}`,
    headers: { "x-churn-pair-token": started.pollToken },
  });
  return delivered.json().token as string;
}

describe("device pairing", () => {
  it("pairs a TV approved from the dashboard, and the TV signs in with its own token", async () => {
    const jellyfin = installJellyfin();
    const app = await buildServer(makeConfig());
    const cookie = await signIn(app);

    // The TV, signed out, starts pairing and polls.
    const started = await startPairing(app);
    expect(started.code).toMatch(/^[A-HJKMNP-Z2-9]{6}$/);
    expect(started.approvePath).toBe(`/#/pair?code=${started.code}`);
    expect(started.signInPath).toBe(`/#/sign-in-device?code=${started.code}`);
    expect(jellyfin.deviceHeaders).toEqual(["Living Room TV"]);
    const poll = () =>
      app.inject({
        method: "GET",
        url: `/api/v1/tv/pair/${started.code}`,
        headers: { "x-churn-pair-token": started.pollToken },
      });
    expect((await poll()).json()).toEqual({ status: "pending" });

    // A person signed in to the dashboard sees what they're approving, then approves.
    const details = await app.inject({
      method: "GET",
      url: `/api/tv/pair/${started.code.toLowerCase()}/details`,
      headers: { cookie },
    });
    expect(details.json()).toMatchObject({ code: started.code, deviceName: "Living Room TV", status: "pending" });
    const approved = await app.inject({ method: "POST", url: `/api/tv/pair/${started.code}/approve`, headers: { cookie } });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().device).toMatchObject({ name: "Living Room TV", user: { id: "user-1", name: "Ada" } });

    // The token comes once.
    const delivered = (await poll()).json();
    expect(delivered).toMatchObject({ status: "approved", user: { id: "user-1" } });
    expect(typeof delivered.token).toBe("string");
    expect((await poll()).statusCode).toBe(404);

    // The TV is signed in as a device, on its own Jellyfin session.
    const bearer = { authorization: `Bearer ${delivered.token}` };
    const session = await app.inject({ method: "GET", url: "/api/v1/auth/session", headers: bearer });
    expect(session.json()).toMatchObject({ authenticated: true, kind: "device", user: { id: "user-1" } });
    const expiresInDays = (Date.parse(session.json().expiresAt) - Date.now()) / 86_400_000;
    expect(expiresInDays).toBeGreaterThan(170);

    // Even an administrator's TV does no admin work, can't pair or manage devices,
    // and can't change the account's password.
    expect((await app.inject({ method: "GET", url: "/api/v1/profiles", headers: bearer })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/v1/tv/devices", headers: bearer })).statusCode).toBe(403);
    for (const headers of [bearer, { cookie: `churn_session=${delivered.token}` }]) {
      const keys = await app.inject({ url: "/api/v1/auth/passkeys", headers });
      expect(keys.statusCode).toBe(403);
    }
    const password = await app.inject({
      method: "POST",
      url: "/api/v1/auth/profile-password",
      headers: bearer,
      payload: { currentPassword: "secret", newPassword: "a-new-long-password" },
    });
    expect(password.statusCode).toBe(403);
    expect(password.json().error.code).toBe("forbidden");

    // The dashboard lists it, and revoking it signs it out of Jellyfin and churn.
    const listed = await app.inject({ method: "GET", url: "/api/tv/devices", headers: { cookie } });
    expect(listed.json().devices).toHaveLength(1);
    const deviceId = listed.json().devices[0].id;
    const revoked = await app.inject({ method: "DELETE", url: `/api/tv/devices/${deviceId}`, headers: { cookie } });
    expect(revoked.statusCode).toBe(204);
    expect(jellyfin.loggedOut).toContain(`device-token-for-QC1`);
    const after = await app.inject({ method: "GET", url: "/api/v1/library", headers: bearer });
    expect(after.statusCode).toBe(401);
    expect(after.json().error.code).toBe("device_not_paired");

    // The browser that approved it is still signed in.
    const browser = await app.inject({ method: "GET", url: "/api/auth/session", headers: { cookie } });
    expect(browser.json()).toMatchObject({ authenticated: true, kind: "admin" });
  });

  it("lets the device's own sign-in page see which device it is, without taking its token", async () => {
    installJellyfin();
    const app = await buildServer(makeConfig());
    const started = await startPairing(app);
    const preview = (token?: string) =>
      app.inject({
        method: "GET",
        url: `/api/tv/pair/${started.code}/preview`,
        headers: token ? { "x-churn-pair-token": token } : {},
      });
    expect((await preview(started.pollToken)).json()).toMatchObject({ deviceName: "Living Room TV", status: "pending" });
    expect((await preview("guess")).statusCode).toBe(404);
    expect((await preview()).statusCode).toBe(400);

    // Signed in with a passkey on that page, the person approves; looking again
    // leaves the token for the device.
    const cookie = await signIn(app);
    await app.inject({ method: "POST", url: `/api/tv/pair/${started.code}/approve`, headers: { cookie } });
    expect((await preview(started.pollToken)).json()).toMatchObject({ status: "approved" });
    const delivered = await app.inject({
      method: "GET",
      url: `/api/tv/pair/${started.code}`,
      headers: { "x-churn-pair-token": started.pollToken },
    });
    expect(delivered.json()).toMatchObject({ status: "approved" });
    expect(typeof delivered.json().token).toBe("string");
  });

  it("lets a paired phone see a waiting TV and sign it in, as its person", async () => {
    installJellyfin();
    const app = await buildServer(makeConfig());
    const cookie = await signIn(app);

    // The phone was paired once, from the dashboard.
    const phoneToken = await pairFromDashboard(app, cookie, "Ada's iPhone", "phone");
    const bearer = { authorization: `Bearer ${phoneToken}` };
    const waiting = () => app.inject({ method: "GET", url: "/api/v1/tv/pairings/waiting", headers: bearer });
    expect((await waiting()).json()).toEqual({ pairings: [] });

    // A TV starts signing in; the phone sees it, by name and code.
    const tv = await startPairing(app, "Living Room TV");
    const listed = (await waiting()).json().pairings;
    expect(listed).toEqual([{ code: tv.code, deviceName: "Living Room TV", expiresAt: expect.any(String) }]);

    // The phone approves it; the TV gets a token of its own, for the same person.
    const approved = await app.inject({ method: "POST", url: `/api/v1/tv/pair/${tv.code}/approve`, headers: bearer });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().device).toMatchObject({ name: "Living Room TV", user: { id: "user-1" } });
    const delivered = (
      await app.inject({ method: "GET", url: `/api/tv/pair/${tv.code}`, headers: { "x-churn-pair-token": tv.pollToken } })
    ).json();
    expect(delivered).toMatchObject({ status: "approved", user: { id: "user-1" } });
    expect(delivered.token).not.toBe(phoneToken);
    expect((await waiting()).json()).toEqual({ pairings: [] });

    // Declining from the phone tells the TV.
    const other = await startPairing(app, "Den TV");
    expect((await app.inject({ method: "POST", url: `/api/v1/tv/pair/${other.code}/deny`, headers: bearer })).statusCode).toBe(204);
    expect((await waiting()).json()).toEqual({ pairings: [] });

    // Signed out, nobody sees what is waiting.
    expect((await app.inject({ method: "GET", url: "/api/v1/tv/pairings/waiting" })).statusCode).toBe(401);

    // Revoking the phone revokes the TV it signed in.
    const devices = (await app.inject({ method: "GET", url: "/api/tv/devices", headers: { cookie } })).json().devices;
    const phoneId = devices.find((device: { name: string }) => device.name === "Ada's iPhone").id;
    await app.inject({ method: "DELETE", url: `/api/tv/devices/${phoneId}`, headers: { cookie } });
    const tvAfter = await app.inject({
      method: "GET",
      url: "/api/v1/library",
      headers: { authorization: `Bearer ${delivered.token}` },
    });
    expect(tvAfter.statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/tv/devices", headers: { cookie } })).json().devices).toEqual([]);
  });

  it("never lets a TV, or a device paired before kinds, sign in another device", async () => {
    installJellyfin();
    const app = await buildServer(makeConfig());
    const cookie = await signIn(app);
    // A TV, and a phone paired before devices said what they were.
    const tv = await pairFromDashboard(app, cookie, "Bedroom TV", "tv");
    const legacy = app.sessionStore.create({ id: "user-1", name: "Ada", isAdmin: true }, "jellyfin-token", {
      kind: "device",
      deviceId: "old-phone",
      deviceName: "Ada's old iPhone",
    }).cookieValue;
    expect(app.sessionStore.listDevices().find((record) => record.deviceId === "old-phone")?.deviceKind).toBeUndefined();
    for (const token of [tv, legacy]) {
      const bearer = { authorization: `Bearer ${token}` };
      const waiting = await startPairing(app, "Den TV");
      expect((await app.inject({ method: "GET", url: "/api/v1/tv/pairings/waiting", headers: bearer })).statusCode).toBe(403);
      for (const action of ["approve", "deny"]) {
        const refused = await app.inject({ method: "POST", url: `/api/v1/tv/pair/${waiting.code}/${action}`, headers: bearer });
        expect(refused.statusCode).toBe(403);
      }
    }
    const badKind = await app.inject({
      method: "POST",
      url: "/api/v1/tv/pair/start",
      payload: { deviceName: "Fridge", deviceKind: "fridge" },
    });
    expect(badKind.statusCode).toBe(400);
    const badAsk = await app.inject({
      method: "POST",
      url: "/api/v1/tv/pair/start",
      payload: { deviceName: "Mac", deviceKind: "computer", askPhones: "yes" },
    });
    expect(badAsk.statusCode).toBe(400);
  });

  it("tells the TV when pairing is denied", async () => {
    installJellyfin();
    const app = await buildServer(makeConfig());
    const cookie = await signIn(app);
    const started = await startPairing(app);
    const denied = await app.inject({ method: "POST", url: `/api/tv/pair/${started.code}/deny`, headers: { cookie } });
    expect(denied.statusCode).toBe(204);
    const again = await app.inject({ method: "POST", url: `/api/tv/pair/${started.code}/approve`, headers: { cookie } });
    expect(again.json().error.code).toBe("pairing_already_decided");
    const poll = () =>
      app.inject({
        method: "GET",
        url: `/api/tv/pair/${started.code}`,
        headers: { "x-churn-pair-token": started.pollToken },
      });
    expect((await poll()).json()).toEqual({ status: "denied" });
    expect((await poll()).statusCode).toBe(404);
  });

  it("keeps the code to itself: wrong tokens, unknown codes and signed-out approvals are refused", async () => {
    installJellyfin();
    const app = await buildServer(makeConfig());
    const started = await startPairing(app);
    const wrongToken = await app.inject({
      method: "GET",
      url: `/api/tv/pair/${started.code}`,
      headers: { "x-churn-pair-token": "guess" },
    });
    expect(wrongToken.statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/api/tv/pair/${started.code}` })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: `/api/tv/pair/${started.code}/approve` })).statusCode).toBe(401);
    const cookie = await signIn(app);
    const unknown = await app.inject({ method: "GET", url: "/api/tv/pair/ZZZZZZ/details", headers: { cookie } });
    expect(unknown.json().error.code).toBe("pairing_not_found");
  });

  it("asks for a name, explains when Quick Connect is off, and limits how often pairing starts", async () => {
    const jellyfin = installJellyfin();
    const app = await buildServer(makeConfig());
    const nameless = await app.inject({ method: "POST", url: "/api/tv/pair/start", payload: { deviceName: " " } });
    expect(nameless.json().error.code).toBe("invalid_request");

    jellyfin.quickConnectEnabled = false;
    const off = await app.inject({ method: "POST", url: "/api/tv/pair/start", payload: { deviceName: "TV" } });
    expect(off.statusCode).toBe(409);
    expect(off.json().error.code).toBe("quick_connect_disabled");

    jellyfin.quickConnectEnabled = true;
    let last = 0;
    for (let index = 0; index < 20; index += 1) {
      last = (await app.inject({ method: "POST", url: "/api/tv/pair/start", payload: { deviceName: "TV" } })).statusCode;
    }
    expect(last).toBe(429);
  });

  it("lets a TV sign itself out without touching anyone else's session", async () => {
    installJellyfin();
    const app = await buildServer(makeConfig());
    const cookie = await signIn(app);
    const started = await startPairing(app);
    await app.inject({ method: "POST", url: `/api/tv/pair/${started.code}/approve`, headers: { cookie } });
    const { token } = (
      await app.inject({
        method: "GET",
        url: `/api/tv/pair/${started.code}`,
        headers: { "x-churn-pair-token": started.pollToken },
      })
    ).json();
    const bearer = { authorization: `Bearer ${token}` };
    expect((await app.inject({ method: "POST", url: "/api/v1/auth/logout", headers: bearer })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/api/auth/session", headers: bearer })).json()).toEqual({
      authenticated: false,
    });
    expect((await app.inject({ method: "GET", url: "/api/auth/session", headers: { cookie } })).json()).toMatchObject({
      authenticated: true,
    });
  });
});

describe("device sessions", () => {
  it("outlive browser sessions and survive a restart with their name", async () => {
    const stateDir = mkdtempSync(path.join(tmpdir(), "churn-device-sessions-"));
    onTestFinished(() => rmSync(stateDir, { recursive: true, force: true }));
    let now = 0;
    const options = { ttlMs: 1_000, deviceTtlMs: 10_000, stateDir, now: () => now, sweepIntervalMs: 0, flushDebounceMs: 0 };
    const store = createMemorySessionStore(options);
    const user = { id: "u", name: "Ada", isAdmin: false };
    const browser = store.create(user, "t1");
    const device = store.create(user, "t2", {
      kind: "device",
      deviceId: "tv-1",
      deviceName: "Den TV",
      deviceKind: "tv",
      approvedBy: "phone-1",
    });
    await store.flush();
    await store.close();

    now = 5_000;
    const reloaded = createMemorySessionStore(options);
    expect(reloaded.get(browser.cookieValue)).toBeUndefined();
    expect(reloaded.get(device.cookieValue)).toMatchObject({
      kind: "device",
      deviceName: "Den TV",
      deviceKind: "tv",
      approvedBy: "phone-1",
    });
    expect(reloaded.listDevices().map((record) => record.deviceId)).toEqual(["tv-1"]);
    expect(reloaded.destroyDevice("tv-1")).toBeDefined();
    expect(reloaded.get(device.cookieValue)).toBeUndefined();
    await reloaded.close();
  });
});
