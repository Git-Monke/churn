import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { matchesTarget, type ApnsTarget } from "./apns.js";

export interface PushRegistration extends ApnsTarget {
  deviceId: string;
  token: string;
  registeredAt: number;
}

export interface StoreOptions {
  stateDir: string;
  target?: ApnsTarget;
  onWarning?: (message: string) => void;
}

/** One registration per device session. Commit to memory only after the atomic rename. */
export function createPushStore<T extends PushRegistration>(name: string, options: StoreOptions) {
  const file = path.join(options.stateDir, name);
  let records = new Map<string, T>();
  try {
    const saved: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(saved)) throw new Error();
    for (const record of saved) {
      if (record && typeof record.deviceId === "string" && typeof record.registeredAt === "number" &&
          typeof record.token === "string" && /^(?:[0-9a-f]{2}){8,256}$/.test(record.token) &&
          typeof record.bundleId === "string" &&
          (record.environment === "development" || record.environment === "production") &&
          (!options.target || matchesTarget(options.target, record))) {
        records.set(record.deviceId, record);
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      options.onWarning?.("Ignoring unreadable push registrations in " + name);
    }
  }

  function commit(next: Map<string, T>) {
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      writeFileSync(temp, JSON.stringify([...next.values()]), { mode: 0o600, flag: "wx" });
      renameSync(temp, file);
      records = next;
    } finally {
      rmSync(temp, { force: true });
    }
  }

  return {
    get: (id: string) => records.get(id),
    list: () => [...records.values()],
    size: () => records.size,
    put(record: T) {
      commit(new Map(records).set(record.deviceId, record));
    },
    remove(id: string) {
      const next = new Map(records);
      if (!next.delete(id)) return false;
      commit(next);
      return true;
    },
  };
}
