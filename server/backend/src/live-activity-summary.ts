import type { ActivityItem } from "./types.js";

/**
 * What the iPhone's "On its way" Live Activity shows, built on the server from
 * Churn's own download list so Churn can push it while the phone sleeps.
 *
 * This ports the phone's `OnItsWaySummary.make` (churn-tvos,
 * `Packages/ChurnKit/Sources/ChurnAPI/OnItsWaySummary.swift`) for the
 * downloads Churn knows about. The phone also has a "finding" stage for
 * titles it is still looking for; the server never produces it.
 */

export type LiveActivityStage = "finding" | "waiting" | "downloading" | "importing" | "ready";

/** One title, with times as Unix milliseconds (converted when sent). */
export interface LiveActivityItem {
  key: string;
  title: string;
  stage: LiveActivityStage;
  /** 0 to 1. */
  progress?: number;
  /** When the download should finish, Unix ms. */
  finishes?: number;
  /** When the download would have started at its current pace, Unix ms. */
  started?: number;
}

export interface LiveActivitySummary {
  items: LiveActivityItem[];
  /** How many more are moving than `items` holds. */
  more: number;
}

/** How many titles the lock screen shows. */
export const SUMMARY_SHOWN = 3;

/** Seconds between the Unix epoch and 2001-01-01, Foundation's reference date. */
export const APPLE_EPOCH_OFFSET_SECONDS = 978_307_200;

const STAGE_RANK: Record<LiveActivityStage, number> = {
  ready: 0,
  importing: 1,
  downloading: 2,
  waiting: 3,
  finding: 4,
};

/**
 * Seconds in a time-left value: "HH:MM:SS" (qBittorrent, as Churn formats it)
 * or "D.HH:MM:SS" (Sonarr/Radarr for long waits).
 */
export function secondsFromClock(clock: string | undefined): number | undefined {
  if (!clock) return undefined;
  const match = /^(?:(\d+)\.)?(\d+):(\d{1,2}):(\d{1,2})$/.exec(clock.trim());
  if (!match) return undefined;
  const [, days, hours, minutes, seconds] = match;
  return Number(days ?? 0) * 86_400 + Number(hours) * 3_600 + Number(minutes) * 60 + Number(seconds);
}

/** The phone's key for a download: the same key search results use. */
export function summaryKey(item: ActivityItem): string {
  if (item.kind === "movie" && item.tmdbId !== undefined) return `movie:${item.tmdbId}`;
  if (item.kind === "series" && item.tvdbId !== undefined) return `series:${item.tvdbId}`;
  return `download:${item.key}`;
}

function summaryItem(item: ActivityItem, nowMs: number): LiveActivityItem {
  const base = { key: summaryKey(item), title: item.title };
  switch (item.status) {
    case "queued":
    case "warning":
      return { ...base, stage: "waiting" };
    case "importing":
      return { ...base, stage: "importing", progress: 1 };
    case "downloading": {
      const progress = Math.min(Math.max(item.progress / 100, 0), 1);
      const secondsLeft = secondsFromClock(item.timeLeft);
      const result: LiveActivityItem = { ...base, stage: "downloading", progress };
      if (secondsLeft !== undefined) {
        result.finishes = nowMs + secondsLeft * 1000;
        // Back-dated so the bar sits at `progress` now and fills at the current pace.
        if (progress > 0 && progress < 1) {
          result.started = nowMs - (secondsLeft * 1000 * progress) / (1 - progress);
        }
      }
      return result;
    }
  }
}

/** What is moving now: the nearest to done first, at most three, and how many more. */
export function buildLiveActivitySummary(items: ActivityItem[], nowMs: number): LiveActivitySummary {
  const moving = items.map((item) => summaryItem(item, nowMs));
  moving.sort((a, b) => {
    const rank = STAGE_RANK[a.stage] - STAGE_RANK[b.stage];
    if (rank !== 0) return rank;
    if (a.finishes !== undefined && b.finishes !== undefined && a.finishes !== b.finishes) {
      return a.finishes - b.finishes;
    }
    if (a.finishes !== undefined && b.finishes === undefined) return -1;
    if (a.finishes === undefined && b.finishes !== undefined) return 1;
    return (b.progress ?? 0) - (a.progress ?? 0);
  });
  return { items: moving.slice(0, SUMMARY_SHOWN), more: Math.max(moving.length - SUMMARY_SHOWN, 0) };
}

/** Unix ms as ActivityKit decodes a `Date` with a plain JSONDecoder: seconds since 2001. */
export function appleDate(unixMs: number): number {
  return unixMs / 1000 - APPLE_EPOCH_OFFSET_SECONDS;
}

/** The content-state the phone decodes as `OnItsWaySummary`; optional keys left out, never null. */
export function contentState(summary: LiveActivitySummary): Record<string, unknown> {
  return {
    items: summary.items.map((item) => {
      const state: Record<string, unknown> = { key: item.key, title: item.title, stage: item.stage };
      if (item.progress !== undefined) state.progress = item.progress;
      if (item.finishes !== undefined) state.finishes = appleDate(item.finishes);
      if (item.started !== undefined) state.started = appleDate(item.started);
      return state;
    }),
    more: summary.more,
  };
}

const PROGRESS_STEP = 0.05;
const TIME_SLACK_MS = 60_000;

function closeTimes(a: number | undefined, b: number | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return Math.abs(a - b) <= TIME_SLACK_MS;
}

/**
 * Whether `next` is not worth a push after `sent`: same titles at the same
 * stages, progress within 5 points, and finish and start times within a
 * minute. The lock screen moves the bar on its own between pushes.
 */
export function isCloseSummary(sent: LiveActivitySummary, next: LiveActivitySummary): boolean {
  if (sent.more !== next.more || sent.items.length !== next.items.length) return false;
  return sent.items.every((a, index) => {
    const b = next.items[index]!;
    return (
      a.key === b.key &&
      a.stage === b.stage &&
      Math.abs((a.progress ?? 0) - (b.progress ?? 0)) < PROGRESS_STEP - 1e-9 &&
      (a.progress === undefined) === (b.progress === undefined) &&
      closeTimes(a.finishes, b.finishes) &&
      closeTimes(a.started, b.started)
    );
  });
}

/** The last thing shown once nothing is moving: what was moving, now ready. */
export function arrivedSummary(sent: LiveActivitySummary): LiveActivitySummary {
  return {
    items: sent.items.map((item) => ({ key: item.key, title: item.title, stage: "ready" as const })),
    more: sent.more,
  };
}
