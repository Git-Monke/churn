import type { BlockedDownloadEvent, ReleaseRepickEvent } from "./schemas/activity.js";

export type { BlockedDownloadEvent, ReleaseRepickEvent };

export interface ReleaseEventStore {
  record(event: Omit<ReleaseRepickEvent, "id" | "at">): ReleaseRepickEvent;
  /** Newest first, capped at `limit`. */
  list(limit?: number): ReleaseRepickEvent[];
  recordBlocked(event: Omit<BlockedDownloadEvent, "id" | "at">): BlockedDownloadEvent;
  listBlocked(limit?: number): BlockedDownloadEvent[];
}

/**
 * Small in-memory rings of recent re-picks and blocked downloads. They let the
 * dashboard explain why a download changed releases or was cancelled.
 */
export function createReleaseEventStore(maxEntries = 20): ReleaseEventStore {
  const events: ReleaseRepickEvent[] = [];
  const blockedEvents: BlockedDownloadEvent[] = [];
  let nextId = 1;

  return {
    record(event) {
      const entry: ReleaseRepickEvent = {
        ...event,
        id: nextId++,
        at: new Date().toISOString(),
      };
      events.unshift(entry);
      if (events.length > maxEntries) {
        events.length = maxEntries;
      }
      return entry;
    },
    list(limit = maxEntries) {
      return events.slice(0, limit);
    },
    recordBlocked(event) {
      const entry: BlockedDownloadEvent = {
        ...event,
        id: nextId++,
        at: new Date().toISOString(),
      };
      blockedEvents.unshift(entry);
      if (blockedEvents.length > maxEntries) {
        blockedEvents.length = maxEntries;
      }
      return entry;
    },
    listBlocked(limit = maxEntries) {
      return blockedEvents.slice(0, limit);
    },
  };
}
