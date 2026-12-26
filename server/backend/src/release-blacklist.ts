import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { normalizeInfoHash } from "./upstream/qbittorrent.js";

export const RELEASE_BLACKLIST_VERSION = 1;
export const RELEASE_BLACKLIST_FILENAME = "release-blacklist.json";

/** Short titles collide across unrelated releases; only long normalized titles match. */
const MIN_TITLE_KEY_LENGTH = 16;

export interface ReleaseBlacklistEntry {
  infoHash?: string;
  titleKey?: string;
  title: string;
  executable: string;
  blockedAt: string;
}

export interface ReleaseBlacklistLookup {
  infoHash?: string;
  title?: string;
}

export interface ReleaseBlacklistInput {
  hash?: string;
  name: string;
  executable: string;
}

export interface ReleaseBlacklist {
  find(release: ReleaseBlacklistLookup): ReleaseBlacklistEntry | undefined;
  /** Adds the release to memory before persisting; deduplicates by hash or title. */
  record(input: ReleaseBlacklistInput): Promise<ReleaseBlacklistEntry>;
  list(): ReleaseBlacklistEntry[];
  /** Reloads whichever entries appeared after the store was created. */
  refresh?(): void;
}

export interface ReleaseBlacklistOptions {
  stateDir: string;
  now?: () => Date;
  onWarning?: (message: string) => void;
}

export function releaseTitleKey(value: string | undefined): string | undefined {
  const key = (value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  return key.length >= MIN_TITLE_KEY_LENGTH ? key : undefined;
}

/** User-facing explanation shown in the picker and the dashboard notice. */
export function blockedReleaseMessage(entry: ReleaseBlacklistEntry): string {
  return `Churn cancelled "${entry.title}" because it contains an executable file ("${entry.executable}"), which can install malware such as viruses. It is blocked from being downloaded again; pick a different version.`;
}

export function createReleaseBlacklistStore(
  options: ReleaseBlacklistOptions,
): ReleaseBlacklist {
  const { stateDir } = options;
  const now = options.now ?? (() => new Date());
  const onWarning = options.onWarning ?? (() => {});
  const filePath = path.join(stateDir, RELEASE_BLACKLIST_FILENAME);
  const entries = loadEntries(filePath, onWarning);
  let writeChain: Promise<void> = Promise.resolve();

  function persist(): Promise<void> {
    const snapshot = [...entries.values()];
    const write = writeChain
      .catch(() => {
        // A failed write must not block every later write.
      })
      .then(() =>
        writeJson(filePath, {
          version: RELEASE_BLACKLIST_VERSION,
          entries: snapshot,
        }),
      );
    writeChain = write;
    return write;
  }

  function find(release: ReleaseBlacklistLookup): ReleaseBlacklistEntry | undefined {
    const hash = release.infoHash ? normalizeInfoHash(release.infoHash) : undefined;
    const titleKey = releaseTitleKey(release.title);
    for (const entry of entries.values()) {
      if (hash && entry.infoHash === hash) {
        return entry;
      }
      if (titleKey && entry.titleKey === titleKey) {
        return entry;
      }
    }
    return undefined;
  }

  return {
    find,
    async record(input) {
      const hash = input.hash ? normalizeInfoHash(input.hash) : undefined;
      const titleKey = releaseTitleKey(input.name);
      const existing = find({ infoHash: hash, title: input.name });
      if (existing) {
        return existing;
      }
      const key = hash ?? titleKey ?? input.name.toLowerCase();
      const entry: ReleaseBlacklistEntry = {
        ...(hash ? { infoHash: hash } : {}),
        ...(titleKey ? { titleKey } : {}),
        title: input.name,
        executable: input.executable,
        blockedAt: now().toISOString(),
      };
      entries.set(key, entry);
      await persist().catch((error: unknown) => {
        onWarning(
          `Could not save release blacklist: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
      return entry;
    },
    list() {
      return [...entries.values()];
    },
  };
}

function loadEntries(
  filePath: string,
  onWarning: (message: string) => void,
): Map<string, ReleaseBlacklistEntry> {
  const entries = new Map<string, ReleaseBlacklistEntry>();
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch {
    // The file is created on the first blocked download.
    return entries;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    onWarning(`Ignoring corrupt release blacklist at ${filePath}`);
    return entries;
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed) ||
    !("version" in parsed) ||
    parsed.version !== RELEASE_BLACKLIST_VERSION
  ) {
    onWarning(`Ignoring unsupported release blacklist at ${filePath}`);
    return entries;
  }
  if (!("entries" in parsed) || !Array.isArray(parsed.entries)) {
    onWarning(`Ignoring malformed release blacklist at ${filePath}`);
    return entries;
  }

  for (const value of parsed.entries) {
    const entry = parseEntry(value);
    if (entry) {
      entries.set(entry.infoHash ?? entry.titleKey ?? entry.title.toLowerCase(), entry);
    }
  }
  return entries;
}

function parseEntry(value: unknown): ReleaseBlacklistEntry | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  if (
    !("title" in value) ||
    typeof value.title !== "string" ||
    !("executable" in value) ||
    typeof value.executable !== "string" ||
    !("blockedAt" in value) ||
    typeof value.blockedAt !== "string"
  ) {
    return undefined;
  }
  return {
    ...("infoHash" in value && typeof value.infoHash === "string" && value.infoHash
      ? { infoHash: value.infoHash }
      : {}),
    ...("titleKey" in value && typeof value.titleKey === "string" && value.titleKey
      ? { titleKey: value.titleKey }
      : {}),
    title: value.title,
    executable: value.executable,
    blockedAt: value.blockedAt,
  };
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value), {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(temporary, filePath);
}
