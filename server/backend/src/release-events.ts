import type { BlockedDownloadEvent, ReleaseRepickEvent } from "./schemas/activity.js";

export type { BlockedDownloadEvent, ReleaseRepickEvent };

export interface ReleaseEventStore {
  record(event: Omit<ReleaseRepickEvent, "id" | "at">): ReleaseRepickEvent;
  /** Newest first, capped at `limit`. */
  list(limit?: number): ReleaseRepickEvent[];
  recordBlocked(
    event: Omit<BlockedDownloadEvent, "id" | "at"> & { ownerTag?: string },
  ): BlockedDownloadEvent;
  /** Newest first, capped at `limit`; only events for `ownerTag` when given. */
  listBlocked(limit?: number, ownerTag?: string): BlockedDownloadEvent[];
}

type StoredBlockedEvent = BlockedDownloadEvent & { ownerTag?: string };

function publicBlockedEvent(event: StoredBlockedEvent): BlockedDownloadEvent {
  return { id: event.id, at: event.at, name: event.name, executable: event.executable };
}

/**
 * Small in-memory rings of recent re-picks and blocked downloads. They let the
 * dashboard explain why a download changed releases or was cancelled.
 */
export function createReleaseEventStore(maxEntries = 20): ReleaseEventStore {
  const events: ReleaseRepickEvent[] = [];
  const blockedEvents: StoredBlockedEvent[] = [];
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
      const entry: StoredBlockedEvent = {
        ...event,
        id: nextId++,
        at: new Date().toISOString(),
      };
      blockedEvents.unshift(entry);
      if (blockedEvents.length > maxEntries) {
        blockedEvents.length = maxEntries;
      }
      return publicBlockedEvent(entry);
    },
    listBlocked(limit = maxEntries, ownerTag) {
      return blockedEvents
        .filter((event) => ownerTag === undefined || event.ownerTag === ownerTag)
        .slice(0, limit)
        .map(publicBlockedEvent);
    },
  };
}
