import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";

import { requireAuth } from "./auth.js";
import type { AppConfig } from "./config.js";
import { ApiError } from "./errors.js";
import { ErrorResponse, ref, stringEnum } from "./schemas/common.js";

export const qualities = ["automatic", "saveSpace", "bestQuality"] as const;
export type DownloadQuality = typeof qualities[number];

function isQuality(value: unknown): value is DownloadQuality {
  return qualities.some((option) => value === option);
}

// One state directory per household. Replace the small file atomically and
// publish the new value only after the write succeeds.
export function householdQuality(stateDir: string, warn: (message: string) => void = console.warn) {
  const file = path.join(stateDir, "download-quality");
  let current: DownloadQuality = "automatic";
  try {
    const saved = readFileSync(file, "utf8").trim();
    if (isQuality(saved)) current = saved;
    else warn("Unknown download quality. Using Automatic.");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") warn(`Cannot read download quality (${code}). Using Automatic.`);
  }
  return {
    read: () => current,
    write(value: DownloadQuality) {
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(file + ".tmp", value, { mode: 0o600 });
      renameSync(file + ".tmp", file);
      current = value;
    },
  };
}

export function registerDownloadQuality(app: FastifyInstance, config: AppConfig, store: ReturnType<typeof householdQuality>) {
  const url = "/api/settings/download-quality";
  const body = Type.Object({ downloadQuality: stringEnum(qualities) });
  const response = { 200: body, default: ref(ErrorResponse) };
  app.get(url, {
    schema: { operationId: "getDownloadQuality", tags: ["requests"], summary: "Read the household download preference", response },
  }, async (request, reply) => {
    requireAuth(request);
    if (!config.qbittorrent.apiKey) throw new ApiError(403, "downloads_disabled", "Downloads are disabled");
    reply.header("cache-control", "no-store");
    return { downloadQuality: store.read() };
  });
  app.put<{ Body: { downloadQuality: DownloadQuality } }>(url, {
    schema: { operationId: "setDownloadQuality", tags: ["requests"], summary: "Set the household download preference", body, response },
  }, async (request, reply) => {
    requireAuth(request);
    if (!config.qbittorrent.apiKey) throw new ApiError(403, "downloads_disabled", "Downloads are disabled");
    reply.header("cache-control", "no-store");
    store.write(request.body.downloadQuality);
    return { downloadQuality: store.read() };
  });
}
