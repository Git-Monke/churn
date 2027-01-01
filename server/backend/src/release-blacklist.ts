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
  /** Every hash of the torrent. Entries from older versions have only `infoHash`. */
  infoHashes?: string[];
  titleKey?: string;
  title: string;
  executable: string;
  blockedAt: string;
}

export interface ReleaseBlacklistLookup {
  infoHash?: string;
  /** Any of these may be a magnet link, which carries the hash itself. */
  magnetUrl?: string;
  downloadUrl?: string;
  guid?: string;
  title?: string;
}

export interface ReleaseBlacklistInput {
  hash?: string;
  /** A v1+v2 torrent has more than one. */
  hashes?: string[];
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

/** One info hash as lowercase hex, whether it was written in hex or base32. */
function hexInfoHash(value: string): string {
  const hash = normalizeInfoHash(value).replace(/^urn:btmh:1220/, "");
  if (!/^[a-z2-7]{32}$/.test(hash)) {
    return hash;
  }
  let bits = "";
  for (const character of hash) {
    bits += "abcdefghijklmnopqrstuvwxyz234567".indexOf(character).toString(2).padStart(5, "0");
  }
  return bits.replace(/.{4}/g, (nibble) => parseInt(nibble, 2).toString(16));
}

/** Some indexers fill the field with zeros. */
function isInfoHash(hash: string): boolean {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hash) && !/^0+$/.test(hash);
}

/** Every info hash a listing gives, in its own field or inside a magnet link. */
function releaseInfoHashes(release: ReleaseBlacklistLookup): string[] {
  const topics = [release.magnetUrl, release.downloadUrl, release.guid]
    .map((url) => url?.trim() ?? "")
    .filter((url) => /^magnet:/i.test(url) && URL.canParse(url))
    .flatMap((url) => new URL(url).searchParams.getAll("xt"))
    .filter((topic) => /^urn:bt[im]h:/i.test(topic));
  return [release.infoHash ?? "", ...topics].map(hexInfoHash).filter((hash) => hash !== "");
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
    const hashes = releaseInfoHashes(release);
    const titleKey = releaseTitleKey(release.title);
    for (const entry of entries.values()) {
      const blocked = entry.infoHashes ?? [];
      if (hashes.some((hash) => hash === entry.infoHash || blocked.includes(hash))) {
        return entry;
      }
      // A fake often copies a good release's name, so the name only counts when
      // there is no hash of the same kind to tell the two apart.
      if (
        hashes.some(
          (hash) => isInfoHash(hash) && blocked.some((other) => other.length === hash.length),
        )
      ) {
        continue;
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
      const hash = input.hash ? hexInfoHash(input.hash) : undefined;
      const infoHashes = [
        ...new Set([input.hash ?? "", ...(input.hashes ?? [])].map(hexInfoHash).filter(isInfoHash)),
      ];
      const titleKey = releaseTitleKey(input.name);
      const existing = find({ infoHash: hash, title: input.name });
      // One found by name, or saved by an older version, may lack these hashes.
      if (existing && infoHashes.every((id) => existing.infoHashes?.includes(id))) {
        return existing;
      }
      const key = hash ?? titleKey ?? input.name.toLowerCase();
      // Caught again with more hashes: what was blocked before stays blocked.
      const previous = entries.get(key);
      const allHashes = [...new Set([...(previous?.infoHashes ?? []), ...infoHashes])];
      const entry: ReleaseBlacklistEntry = {
        ...(hash ? { infoHash: hash } : {}),
        ...(titleKey ? { titleKey } : {}),
        title: input.name,
        executable: input.executable,
        blockedAt: now().toISOString(),
        ...previous,
        ...(allHashes.length > 0 ? { infoHashes: allHashes } : {}),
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
    ...("infoHashes" in value && Array.isArray(value.infoHashes)
      ? { infoHashes: value.infoHashes.filter((hash) => typeof hash === "string" && isInfoHash(hash)) }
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
