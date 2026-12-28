import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { householdQuality } from "../src/download-quality.js";
import { buildServer } from "../src/server.js";
import type { AppConfig } from "../src/config.js";
function testConfig(): AppConfig {
  const serverDir = mkdtempSync(path.join(tmpdir(), "churn-contract-"));
  onTestFinished(() => rmSync(serverDir, { recursive: true, force: true }));
  return {
    host: "127.0.0.1",
    port: 0,
    serverDir,
    frontendDist: "/nonexistent",
    requestTimeoutMs: 100,
    releaseTimeoutMs: 100,
    searchTimeoutMs: 100,
    sessionTtlMs: 60_000,
    stateDir: path.join(serverDir, "state"),
    cookieSecure: "auto",
    jellyfinPublicUrl: "http://jellyfin.test:8096",
    jellyfinPublicUrlExplicit: true,
    services: {
      jellyfin: { id: "jellyfin", name: "Jellyfin", url: "http://jellyfin.test:8096" },
      sonarr: { id: "sonarr", name: "Sonarr", url: "http://sonarr.test:8989" },
      radarr: { id: "radarr", name: "Radarr", url: "http://radarr.test:7878" },
    },
    qbittorrent: { url: "http://qbittorrent.test:8080" },
    prowlarr: { url: "http://prowlarr.test:9696" },
    introdb: { url: "https://api.introdb.test", timeoutMs: 100 },
    vpn: { statusUrl: "http://vpn-status.test:8098", timeoutMs: 100 },
  } as unknown as AppConfig;
}

describe("household download quality", () => {
  it("can make the first write before other stores have started", () => {
    const { stateDir } = testConfig();
    const store = householdQuality(stateDir);
    store.write("saveSpace");
    expect(householdQuality(stateDir).read()).toBe("saveSpace");
  });

  it("keeps the server available when the preference cannot be read", () => {
    const warnings: string[] = [];
    const { stateDir } = testConfig();
    const store = householdQuality(stateDir, (message) => warnings.push(message));
    store.write("automatic");
    const bad = householdQuality(path.join(stateDir, "download-quality"), (message) => warnings.push(message));
    expect(bad.read()).toBe("automatic");
    expect(warnings).toHaveLength(1);
  });

  it("shares the choice across devices and restarts, without changing another household", async () => {
    const config = testConfig();
    config.qbittorrent.apiKey = "test";
    const url = "/api/v1/settings/download-quality";
    const open = async (settings: AppConfig) => {
      const server = await buildServer(settings);
      const device = (id: string) => ({
        authorization: `Bearer ${server.sessionStore.create({ id, name: id, isAdmin: false }, "fake", {
          kind: "device", deviceId: id, deviceKind: id === "first" ? "tv" : "phone",
        }).cookieValue}`,
      });
      return { server, one: device("first"), two: device("second") };
    };
    const { server, one, two } = await open(config);
    try {
      expect((await server.inject({ method: "GET", url })).statusCode).toBe(401);
      const read = () => server.inject({ method: "GET", url, headers: two });
      expect((await read()).json()).toEqual({ downloadQuality: "automatic" });
      const write = (downloadQuality: string) => server.inject({
        method: "PUT", url, headers: one, payload: { downloadQuality },
      });
      for (const value of ["saveSpace", "automatic", "bestQuality"]) {
        expect((await write(value)).statusCode).toBe(200);
        expect((await read()).json()).toEqual({ downloadQuality: value });
      }
      expect((await write("other")).statusCode).toBe(400);
    } finally {
      await server.close();
    }
    const separate = testConfig();
    separate.qbittorrent.apiKey = "test";
    const disabled = testConfig();
    for (const settings of [config, separate, disabled]) {
      const again = await open(settings);
      try {
        const result = await again.server.inject({ method: "GET", url, headers: again.one });
        if (settings === disabled) {
          expect(result.statusCode).toBe(403);
          const denied = await again.server.inject({
            method: "PUT", url, headers: again.two, payload: { downloadQuality: "saveSpace" },
          });
          expect(denied.statusCode).toBe(403);
        } else {
          expect(result.json().downloadQuality).toBe(settings === config ? "bestQuality" : "automatic");
        }
      } finally {
        await again.server.close();
      }
    }
  });
});
