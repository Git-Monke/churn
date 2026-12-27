import type { CachedImage, ImageCache } from "./image-cache.js";
import { UpstreamError } from "./errors.js";
import { fetchWithTimeout } from "./http.js";

interface BrandResult {
  name?: string;
  domain?: string;
  icon?: string;
  _score?: number;
  qualityScore?: number;
}

interface CacheEntry {
  url: string | null;
  at: number;
}

export interface CreatorLogoService {
  getLogo(name: string): Promise<CachedImage | null>;
}

export interface CreatorLogoServiceOptions {
  imageCache: ImageCache;
  now?: () => number;
  searchIntervalMs?: number;
  retryBaseMs?: number;
  onWarning?: (message: string) => void;
}

const SEARCH_URL = "https://api.brandfetch.io/v2/search";
const LOGO_CDN = "https://cdn.brandfetch.io/domain";
const FOUND_TTL = 30 * 24 * 60 * 60 * 1000;
const MISSING_TTL = 60 * 60 * 1000;
const SEARCH_TIMEOUT_MS = 8_000;
const IMAGE_TIMEOUT_MS = 8_000;

const LEGAL_TOKENS: Record<string, true> = {
  the: true,
  llc: true,
  inc: true,
  incorporated: true,
  ltd: true,
  limited: true,
  co: true,
  corp: true,
  corporation: true,
  company: true,
  gmbh: true,
  plc: true,
  sa: true,
  ag: true,
  srl: true,
  nv: true,
  bv: true,
  lp: true,
  llp: true,
  pte: true,
};

// Words that qualify a brand without changing which company it is. Keeping
// these out of the core allows "Marvel Studios", "DreamWorks Pictures", and
// "DreamWorks Animation" to match their parent brand.
const GENERIC_TOKENS: Record<string, true> = {
  studios: true,
  studio: true,
  pictures: true,
  picture: true,
  television: true,
  tv: true,
  network: true,
  networks: true,
  channel: true,
  channels: true,
  films: true,
  film: true,
  entertainment: true,
  productions: true,
  production: true,
  company: true,
  group: true,
  media: true,
  streaming: true,
  original: true,
  originals: true,
  animation: true,
  classics: true,
  one: true,
  prime: true,
  video: true,
  videos: true,
};

class BrandfetchError extends UpstreamError {
  readonly retryAfterMs: number;

  constructor(kind: "http" | "unreachable", message: string, status?: number, retryAfterMs = 0) {
    super("brandfetch", kind, message, status);
    this.retryAfterMs = retryAfterMs;
  }
}

function normalise(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9+]+/g, " ")
    .trim();
}

function words(value: string): string[] {
  return normalise(value.replace(/\+/g, " ")).split(" ").filter(Boolean);
}

function compact(value: string): string {
  return normalise(value)
    .replace(/\+/g, "plus")
    .replace(/\s+/g, "");
}

function meaningfulWords(value: string): string[] {
  const all = words(value);
  const meaningful = all.filter((word) => !LEGAL_TOKENS[word]);
  return meaningful.length > 0 ? meaningful : all;
}

function coreWords(value: string): string[] {
  const all = meaningfulWords(value);
  const core = all.filter((word) => !GENERIC_TOKENS[word]);
  return core.length > 0 ? core : all;
}

function cacheKey(value: string): string {
  return coreWords(value).join(" ") || normalise(value);
}

function isCompatible(brandName: string, creatorName: string): boolean {
  const brand = coreWords(brandName);
  const creator = coreWords(creatorName);
  if (brand.length === 0 || creator.length === 0) return false;

  const [shorter, longer] =
    brand.length <= creator.length ? [brand, creator] : [creator, brand];
  return shorter.every((word, index) => word === longer[index]);
}

function isBrandResult(value: unknown): value is BrandResult {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    value !== null &&
    "domain" in value
  );
}

function tokenFromIcon(icon: string | undefined): string | undefined {
  if (!icon) return undefined;
  try {
    return new URL(icon).searchParams.get("c") ?? undefined;
  } catch {
    return undefined;
  }
}

function firstToken(results: BrandResult[]): string | undefined {
  for (const result of results) {
    const token = tokenFromIcon(result.icon);
    if (token) return token;
  }
  return undefined;
}

function isAuthFailure(error: unknown): boolean {
  return error instanceof UpstreamError &&
    (error.status === 401 || error.status === 403);
}

function isRetryable(error: unknown): boolean {
  if (!(error instanceof UpstreamError)) return true;
  if (error.kind === "unreachable") return true;
  return error.status === 429 || (error.status !== undefined && error.status >= 500);
}

function retryDelay(error: unknown, attempt: number, baseMs: number): number {
  const retryAfter =
    error instanceof BrandfetchError ? error.retryAfterMs : 0;
  return Math.max(retryAfter, baseMs * 2 ** attempt);
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Pick the Brandfetch hit that names the creator rather than a related but
 * different company. Domain agreement breaks ties such as ABC (.com versus
 * .es), and CBS (cbs.com versus cbsnews.com).
 */
function pickBrand(
  results: BrandResult[],
  name: string,
): BrandResult | undefined {
  const compactName = compact(name);
  if (!compactName) return undefined;

  let best: { result: BrandResult; score: number } | undefined;
  for (const result of results) {
    const brandName = result.name?.trim();
    const domain = result.domain?.trim().toLowerCase();
    if (!brandName || !domain) continue;
    if ((result._score ?? 0) < 20) continue;
    if (!isCompatible(brandName, name)) continue;

    const label = (domain.split(".")[0] ?? "").replace(/[^a-z0-9]/g, "");
    let score = 0;
    if (label === compactName) score += 50;
    else if (label.startsWith(compactName) || compactName.startsWith(label)) {
      score += 20;
    }
    if (domain.endsWith(".com")) score += 5;
    else if (domain.endsWith(".tv")) score += 3;
    score += Math.min(20, (result._score ?? 0) / 5);
    score += result.qualityScore ?? 0;

    if (!best || score > best.score) best = { result, score };
  }
  return best?.result;
}

function brandLogoUrls(result: BrandResult, token: string | undefined): string[] {
  const domain = result.domain?.trim();
  const authToken = tokenFromIcon(result.icon) ?? token;
  const urls: string[] = [];
  if (domain && authToken) {
    const auth = `?c=${encodeURIComponent(authToken)}`;
    const base = `${LOGO_CDN}/${encodeURIComponent(domain)}`;
    urls.push(`${base}/theme/dark/logo/fallback/404${auth}`);
    urls.push(`${base}/logo/fallback/404${auth}`);
  }
  if (result.icon) urls.push(result.icon);
  if (domain && authToken) {
    urls.push(
      `${LOGO_CDN}/${encodeURIComponent(domain)}/icon?c=${encodeURIComponent(authToken)}`,
    );
  }
  return [...new Set(urls)];
}

async function loadLogoImage(url: string): Promise<CachedImage | null> {
  const response = await fetchWithTimeout(
    "brandfetch",
    url,
    { headers: { accept: "image/*" } },
    IMAGE_TIMEOUT_MS,
  );
  if (response.status === 404 || response.status === 403) return null;
  if (!response.ok) {
    throw new BrandfetchError(
      "http",
      `Brandfetch image request failed with ${response.status}`,
      response.status,
    );
  }
  const contentType = response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
  if (!contentType.startsWith("image/")) return null;
  const body = Buffer.from(await response.arrayBuffer());
  return body.byteLength > 0 ? { body, contentType } : null;
}

export function createCreatorLogoService(
  options: CreatorLogoServiceOptions,
): CreatorLogoService {
  const { imageCache } = options;
  const now = options.now ?? Date.now;
  const searchIntervalMs = options.searchIntervalMs ?? 300;
  const retryBaseMs = options.retryBaseMs ?? 500;
  const warn = options.onWarning ?? (() => undefined);
  const memory = new Map<string, CacheEntry>();
  const pending = new Map<string, Promise<CachedImage | null>>();
  let token: string | undefined;
  let searchQueue: Promise<void> = Promise.resolve();
  let lastSearchAt = 0;

  function readCache(name: string): { found: boolean; url: string | null } {
    const key = cacheKey(name);
    const entry = memory.get(key);
    if (!entry) return { found: false, url: null };
    const ttl = entry.url ? FOUND_TTL : MISSING_TTL;
    if (now() - entry.at > ttl) {
      memory.delete(key);
      return { found: false, url: null };
    }
    return { found: true, url: entry.url };
  }

  function writeCache(name: string, url: string | null): void {
    memory.set(cacheKey(name), { url, at: now() });
  }

  async function withSearchSlot<T>(task: () => Promise<T>): Promise<T> {
    const run = searchQueue.then(async () => {
      const wait = lastSearchAt + searchIntervalMs - now();
      if (wait > 0) await pause(wait);
      try {
        return await task();
      } finally {
        lastSearchAt = now();
      }
    });
    searchQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function fetchBrandsOnce(
    name: string,
    activeToken: string | undefined,
  ): Promise<BrandResult[]> {
    const params = activeToken ? `?c=${encodeURIComponent(activeToken)}` : "";
    const response = await fetchWithTimeout(
      "brandfetch",
      `${SEARCH_URL}/${encodeURIComponent(name)}${params}`,
      { headers: { accept: "application/json" } },
      SEARCH_TIMEOUT_MS,
    );
    if (!response.ok) {
      const retryAfter = Number(response.headers.get("retry-after"));
      throw new BrandfetchError(
        "http",
        `Brandfetch search failed with ${response.status}`,
        response.status,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 0,
      );
    }
    const payload: unknown = await response.json();
    return Array.isArray(payload) ? payload.filter(isBrandResult) : [];
  }

  async function fetchBrands(
    name: string,
    activeToken: string | undefined,
  ): Promise<BrandResult[]> {
    return withSearchSlot(async () => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await fetchBrandsOnce(name, activeToken);
        } catch (error) {
          if (!isRetryable(error) || attempt >= 3) throw error;
          await pause(retryDelay(error, attempt, retryBaseMs));
        }
      }
    });
  }

  async function searchBrands(name: string): Promise<BrandResult[]> {
    try {
      const results = await fetchBrands(name, token);
      token ??= firstToken(results);
      return results;
    } catch (error) {
      if (!token || !isAuthFailure(error)) throw error;
      token = undefined;
      const results = await fetchBrands(name, undefined);
      token = firstToken(results);
      return results;
    }
  }

  async function resolveLogo(
    name: string,
    cachedUrl: string,
  ): Promise<CachedImage | null> {
    if (cachedUrl) {
      const cached = await imageCache.getOrLoad(`creator-logo|${cachedUrl}`, () =>
        loadLogoImage(cachedUrl),
      );
      if (cached) return cached;
    }

    const queries = [
      ...new Set([
        name,
        `${name} networks`,
        `${name} television network`,
        `${name} studios`,
      ]),
    ];
    for (const query of queries) {
      const results = await searchBrands(query);
      if (results.length === 0) continue;
      const brand = pickBrand(results, name);
      if (!brand) continue;
      for (const url of brandLogoUrls(brand, token)) {
        const image = await imageCache.getOrLoad(`creator-logo|${url}`, () =>
          loadLogoImage(url),
        );
        if (!image) continue;
        writeCache(name, url);
        return image;
      }
    }
    writeCache(name, null);
    return null;
  }

  return {
    async getLogo(name) {
      const key = cacheKey(name);
      const existing = pending.get(key);
      if (existing) return existing;

      const request = (async () => {
        const cached = readCache(name);
        if (cached.found) {
          if (cached.url === null) return null;
          try {
            return await resolveLogo(name, cached.url);
          } catch (error) {
            warn(`creator logo refresh failed for ${name}: ${errorMessage(error)}`);
            throw error;
          }
        }
        try {
          return await resolveLogo(name, "");
        } catch (error) {
          warn(`creator logo lookup failed for ${name}: ${errorMessage(error)}`);
          throw error;
        }
      })().finally(() => pending.delete(key));

      pending.set(key, request);
      return request;
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
