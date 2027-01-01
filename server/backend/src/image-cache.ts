import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

export interface CachedImage {
  body: Buffer;
  contentType: string;
}

export type ImageCache = ReturnType<typeof createImageCache>;

export interface ImageCacheOptions {
  /** Directory for cached image files, usually `server/cache/images`. */
  cacheDir: string;
  maxDiskBytes?: number;
  maxMemoryBytes?: number;
  maxAgeMs?: number;
  maxConcurrentLoads?: number;
  now?: () => number;
  onWarning?: (message: string) => void;
}

const DEFAULT_MAX_DISK_BYTES = 512 * 1024 * 1024;
const DEFAULT_MAX_MEMORY_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_MAX_CONCURRENT_LOADS = 16;
const MAX_MEMORY_ENTRIES = 256;
const PRUNE_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Persistent poster cache: one `<sha256>.bin` file per image holding a JSON
 * content-type line followed by raw bytes, plus a small LRU in memory so repeat
 * posters do not even touch disk. Cache failures never fail an image request.
 */
export function createImageCache(options: ImageCacheOptions) {
  const { cacheDir } = options;
  const maxDiskBytes = options.maxDiskBytes ?? DEFAULT_MAX_DISK_BYTES;
  const maxMemoryBytes = options.maxMemoryBytes ?? DEFAULT_MAX_MEMORY_BYTES;
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const now = options.now ?? Date.now;
  const warn = options.onWarning ?? (() => undefined);

  const memory = new Map<string, { image: CachedImage; storedAt: number; size: number }>();
  let memoryBytes = 0;
  const inflight = new Map<string, Promise<CachedImage | null>>();
  const maxConcurrentLoads = options.maxConcurrentLoads ?? DEFAULT_MAX_CONCURRENT_LOADS;
  const loadQueue: Array<() => void> = [];
  let activeLoads = 0;
  let tempCounter = 0;
  let lastPruneAt = 0;
  let pruning = false;

  function remember(hash: string, image: CachedImage, storedAt: number): void {
    if (image.body.byteLength > maxMemoryBytes) {
      return;
    }
    const existing = memory.get(hash);
    if (existing) {
      memory.delete(hash);
      memoryBytes -= existing.size;
    }
    memory.set(hash, { image, storedAt, size: image.body.byteLength });
    memoryBytes += image.body.byteLength;
    while (
      memory.size > MAX_MEMORY_ENTRIES ||
      (memoryBytes > maxMemoryBytes && memory.size > 0)
    ) {
      const oldest = memory.keys().next().value as string | undefined;
      if (oldest === undefined) {
        break;
      }
      const evicted = memory.get(oldest);
      memory.delete(oldest);
      memoryBytes -= evicted?.size ?? 0;
    }
  }

  async function readDisk(hash: string): Promise<CachedImage | null> {
    const file = path.join(cacheDir, `${hash}.bin`);
    try {
      const info = await stat(file);
      if (now() - info.mtimeMs > maxAgeMs) {
        return null;
      }
      const raw = await readFile(file);
      const newline = raw.indexOf(10);
      if (newline < 1 || newline > 4096) {
        return null;
      }
      const header = JSON.parse(raw.subarray(0, newline).toString("utf8")) as {
        contentType?: unknown;
      };
      if (typeof header.contentType !== "string") {
        return null;
      }
      return {
        contentType: header.contentType,
        body: Buffer.from(raw.buffer, raw.byteOffset + newline + 1, raw.byteLength - newline - 1),
      };
    } catch {
      return null;
    }
  }

  async function writeDisk(hash: string, image: CachedImage): Promise<void> {
    const file = path.join(cacheDir, `${hash}.bin`);
    const tmp = path.join(cacheDir, `${hash}.${process.pid}.${++tempCounter}.tmp`);
    try {
      await mkdir(cacheDir, { recursive: true });
      const header = Buffer.from(`${JSON.stringify({ contentType: image.contentType })}\n`, "utf8");
      await writeFile(tmp, Buffer.concat([header, image.body]));
      await rename(tmp, file);
    } catch (error) {
      await unlink(tmp).catch(() => undefined);
      warn(`image cache write failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function prune(): Promise<void> {
    if (pruning) {
      return;
    }
    pruning = true;
    try {
      const names = await readdir(cacheDir).catch(() => [] as string[]);
      const entries: Array<{ hash: string; file: string; mtimeMs: number; size: number }> = [];
      for (const name of names) {
        if (!name.endsWith(".bin")) {
          continue;
        }
        const file = path.join(cacheDir, name);
        try {
          const info = await stat(file);
          entries.push({
            hash: name.slice(0, -4),
            file,
            mtimeMs: info.mtimeMs,
            size: info.size,
          });
        } catch {
          // Removed concurrently.
        }
      }

      const cutoff = now() - maxAgeMs;
      let total = 0;
      const live = entries.filter((entry) => {
        if (entry.mtimeMs < cutoff) {
          void unlink(entry.file).catch(() => undefined);
          return false;
        }
        total += entry.size;
        return true;
      });
      live.sort((a, b) => a.mtimeMs - b.mtimeMs);

      for (const entry of live) {
        if (total <= maxDiskBytes) {
          break;
        }
        try {
          await unlink(entry.file);
          total -= entry.size;
          const cached = memory.get(entry.hash);
          if (cached) {
            memory.delete(entry.hash);
            memoryBytes -= cached.size;
          }
        } catch {
          // Already gone.
        }
      }
    } finally {
      pruning = false;
    }
  }

  return {
    /** Loads from memory/disk first; concurrent misses for the same key share one loader call. */
    getOrLoad(key: string, loader: () => Promise<CachedImage | null>): Promise<CachedImage | null> {
      const hash = createHash("sha256").update(key).digest("hex");
      const hit = memory.get(hash);
      if (hit) {
        if (now() - hit.storedAt <= maxAgeMs) {
          memory.delete(hash);
          memory.set(hash, hit);
          return Promise.resolve(hit.image);
        }
        memory.delete(hash);
        memoryBytes -= hit.size;
      }

      const pending = inflight.get(hash);
      if (pending) {
        return pending;
      }

      const task = (async () => {
        const diskHit = await readDisk(hash);
        if (diskHit) {
          remember(hash, diskHit, now());
          return diskHit;
        }
        if (activeLoads < maxConcurrentLoads) {
          activeLoads += 1;
        } else {
          await new Promise<void>((resolve) => loadQueue.push(resolve));
        }
        let loaded: CachedImage | null;
        try {
          loaded = await loader();
        } finally {
          const next = loadQueue.shift();
          if (next) {
            next();
          } else {
            activeLoads -= 1;
          }
        }
        if (loaded) {
          remember(hash, loaded, now());
          await writeDisk(hash, loaded);
          if (now() - lastPruneAt > PRUNE_INTERVAL_MS) {
            lastPruneAt = now();
            void prune().catch((error: unknown) =>
              warn(`image cache prune failed: ${String(error)}`),
            );
          }
        }
        return loaded;
      })().finally(() => {
        inflight.delete(hash);
      });

      inflight.set(hash, task);
      return task;
    },
  };
}
