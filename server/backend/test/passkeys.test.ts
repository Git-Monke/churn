import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { SESSION_COOKIE_NAME } from "../src/auth.js";
import { loadConfig } from "../src/config.js";
import { createPasskeyStore, type PasskeyRecord } from "../src/passkey-store.js";
import { passkeyHandle } from "../src/routes/passkeys.js";
import { buildServer } from "./support/build-server.js";

const origin = "https://churn.example.com";
const temporaryDirs: string[] = [];

function temporaryDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "churn-passkeys-"));
  temporaryDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("passkey persistence", () => {
  it("persists updates, rejects stale writes, and keeps the token file private", () => {
    const dir = temporaryDir();
    const store = createPasskeyStore(dir);
    const record: PasskeyRecord = {
      id: "credential", origin, publicKey: "example", counter: 0, userId: "jellyfin-user",
      accessToken: "fixture-token", deviceId: "device-id", label: "Test key",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    expect(store.add(record)).toBe(true);
    expect(store.add(record)).toBe(false);
    expect(store.update(record, 1)).toBe(true);
    expect(store.update(record, 2)).toBe(false);
    expect(createPasskeyStore(dir).get(record.id)?.counter).toBe(1);
    expect(statSync(path.join(dir, "passkeys.json")).mode & 0o777).toBe(0o600);
    store.remove([record]);
    expect(createPasskeyStore(dir).get(record.id)).toBeUndefined();
    expect(store.update(record, 2)).toBe(false);
  });
});

describe("passkey routes", () => {
  it("allows only the configured origin and identifies the person before enrolling", async () => {
    const dir = temporaryDir();
    const app = await buildServer(loadConfig({
      serverDir: dir, readDotEnv: false,
      env: { CHURN_STATE_DIR: dir, CHURN_PASSKEY_ORIGIN: origin },
    }));
    try {
      const request = { method: "POST" as const, url: "/api/auth/passkeys/authenticate/options" };
      const headers = { host: "churn.example.com", origin };
      const available = await app.inject("/api/auth/passkeys/available");
      expect(available.json()).toEqual({ origin });

      expect((await app.inject({ ...request, headers: { host: headers.host } })).statusCode).toBe(403);
      expect((await app.inject({
        ...request, headers: { ...headers, origin: "http://churn.example.com" },
      })).statusCode).toBe(403);

      const options = await app.inject({ ...request, headers });
      expect(options.statusCode).toBe(200);
      expect(options.json()).toMatchObject({ rpId: headers.host, userVerification: "required" });
      expect(options.cookies.find(({ value }) => value)?.httpOnly).toBe(true);
      expect(options.cookies.find(({ value }) => value)?.secure).toBe(true);
      expect(options.cookies.find(({ value }) => value)?.sameSite).toBe("Strict");
      const unnamed = await app.inject({
        ...request, url: "/api/auth/passkeys/register/options", headers, payload: {},
      });
      expect(unnamed.statusCode).toBe(400);
      expect(unnamed.json()).toMatchObject({ error: { code: "invalid_request" } });
      const unknownPerson = await app.inject({
        ...request,
        url: "/api/auth/passkeys/register/options",
        headers,
        payload: { profileId: "missing", password: "secret", label: "Key" },
      });
      expect(unknownPerson.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it("lets an admin move the passkey origin while keeping old passkeys", async () => {
    const dir = temporaryDir();
    const newOrigin = "https://new.example.com";
    createPasskeyStore(dir).add({
      id: "credential", origin, publicKey: "example", counter: 0, userId: "admin",
      accessToken: "fixture-token", deviceId: "device-id", label: "Laptop",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const config = () => loadConfig({
      serverDir: dir, readDotEnv: false,
      env: { CHURN_STATE_DIR: dir, CHURN_PASSKEY_ORIGIN: origin },
    });
    let app = await buildServer(config());
    try {
      const admin = app.sessionStore.create(
        { id: "admin", name: "admin", isAdmin: true }, "token", { kind: "admin", deviceId: "device-id" },
      );
      const regular = app.sessionStore.create(
        { id: "regular", name: "regular", isAdmin: false }, "token", { kind: "direct", deviceId: "device-id" },
      );
      const adminCookie = `${SESSION_COOKIE_NAME}=${admin.cookieValue}`;
      const regularCookie = `${SESSION_COOKIE_NAME}=${regular.cookieValue}`;
      const update = (cookie: string | undefined, value: unknown, headers = {
        host: "new.example.com", origin: newOrigin,
      }) => app.inject({
        method: "PUT",
        url: "/api/auth/passkeys/origin",
        headers: { ...headers, ...(cookie ? { cookie } : {}) },
        payload: { origin: value },
      });

      expect((await update(undefined, newOrigin)).statusCode).toBe(401);
      const forbidden = await update(regularCookie, newOrigin);
      expect(forbidden.statusCode).toBe(403);
      expect(forbidden.json()).toMatchObject({ error: { code: "forbidden" } });
      for (const invalid of ["http://churn.example.com/path", "ftp://churn.example.com", "not a url"]) {
        const rejected = await update(adminCookie, invalid);
        expect(rejected.statusCode).toBe(400);
        expect(rejected.json()).toMatchObject({ error: { code: "invalid_request" } });
      }
      expect((await app.inject("/api/auth/passkeys/available")).json()).toEqual({ origin });

      const changed = await update(adminCookie, newOrigin);
      expect(changed.statusCode).toBe(200);
      expect(changed.json()).toEqual({ origin: newOrigin });
      expect((await app.inject("/api/auth/passkeys/available")).json()).toEqual({ origin: newOrigin });
      expect(statSync(path.join(dir, "passkey-origin.json")).mode & 0o777).toBe(0o600);
      expect(createPasskeyStore(dir).get("credential")?.origin).toBe(origin);
      expect((await app.inject({
        method: "GET", url: "/api/auth/passkeys", headers: { cookie: adminCookie },
      })).json()).toEqual([]);

      await app.close();
      app = await buildServer(config());
      expect((await app.inject("/api/auth/passkeys/available")).json()).toEqual({ origin: newOrigin });
      expect(createPasskeyStore(dir).get("credential")?.origin).toBe(origin);

      const restartedAdmin = app.sessionStore.create(
        { id: "admin", name: "admin", isAdmin: true }, "token", { kind: "admin", deviceId: "device-id" },
      );
      const restartedCookie = `${SESSION_COOKIE_NAME}=${restartedAdmin.cookieValue}`;
      const back = await app.inject({
        method: "PUT",
        url: "/api/auth/passkeys/origin",
        headers: { cookie: restartedCookie, host: "churn.example.com", origin },
        payload: { origin },
      });
      expect(back.statusCode).toBe(200);
      expect(back.json()).toEqual({ origin });
      expect((await app.inject({
        method: "GET", url: "/api/auth/passkeys", headers: { cookie: restartedCookie },
      })).json()).toEqual([
        { id: "credential", label: "Laptop", createdAt: "2026-01-01T00:00:00.000Z" },
      ]);
    } finally {
      await app.close();
    }
  });

  it("keeps each person's passkey a separate credential", () => {
    const shared = "jellyfin-user";
    const jacob = passkeyHandle(origin, shared, "profile-jacob").toString("base64url");
    const marcus = passkeyHandle(origin, shared, "profile-marcus").toString("base64url");
    expect(jacob).not.toBe(marcus);
    expect(passkeyHandle(origin, shared)).toEqual(passkeyHandle(origin, shared, undefined));
    expect(passkeyHandle(origin, shared, "profile-jacob")).not.toEqual(
      passkeyHandle("https://other.example.com", shared, "profile-jacob"),
    );
  });
});
