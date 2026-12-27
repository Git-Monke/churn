import { afterEach, describe, expect, it, vi } from "vitest";

import { createCreatorLogoService } from "../src/creator-logos.js";
import type { CachedImage, ImageCache } from "../src/image-cache.js";

function brandFetchSuccess(name: string, domain: string) {
  return new Response(
    JSON.stringify([
      {
        name,
        domain,
        icon: "https://cdn.brandfetch.io/id/w/128/h/128/fallback/lettermark/icon.webp?c=token",
        _score: 120,
        qualityScore: 0.9,
      },
    ]),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function imageResponse() {
  return new Response(new Uint8Array([1, 2, 3]), {
    status: 200,
    headers: { "content-type": "image/webp" },
  });
}

function createMemoryImageCache(): ImageCache {
  const entries = new Map<string, CachedImage>();
  return {
    async getOrLoad(key, loader) {
      const hit = entries.get(key);
      if (hit) return hit;
      const loaded = await loader();
      if (loaded) entries.set(key, loaded);
      return loaded;
    },
  } as ImageCache;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("creator logo service", () => {
  it("matches related company names and shares one lookup across variants", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/v2/search/")) {
        return brandFetchSuccess("DreamWorks Animation", "dreamworks.com");
      }
      return imageResponse();
    });
    vi.stubGlobal("fetch", fetchMock);

    const service = createCreatorLogoService({
      imageCache: createMemoryImageCache(),
      searchIntervalMs: 0,
      retryBaseMs: 0,
    });

    await expect(service.getLogo("DreamWorks Pictures")).resolves.not.toBeNull();
    const searchesAfterFirst = fetchMock.mock.calls.filter(([input]) =>
      String(input).includes("/v2/search/"),
    ).length;
    expect(searchesAfterFirst).toBe(1);

    await expect(service.getLogo("DreamWorks Animation")).resolves.not.toBeNull();
    const searchesAfterSecond = fetchMock.mock.calls.filter(([input]) =>
      String(input).includes("/v2/search/"),
    ).length;
    expect(searchesAfterSecond).toBe(1);
  });

  it("retries rate-limited searches instead of reporting a missing logo", async () => {
    let attempts = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/v2/search/")) {
        attempts += 1;
        return attempts < 3
          ? new Response(null, { status: 429 })
          : brandFetchSuccess("Netflix", "netflix.com");
      }
      return imageResponse();
    });
    vi.stubGlobal("fetch", fetchMock);

    const service = createCreatorLogoService({
      imageCache: createMemoryImageCache(),
      searchIntervalMs: 0,
      retryBaseMs: 0,
    });

    await expect(service.getLogo("Netflix Originals")).resolves.not.toBeNull();
    expect(attempts).toBe(3);
  });

  it("does not cache a transient failure as a missing logo", async () => {
    let available = false;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/v2/search/")) {
        return available
          ? brandFetchSuccess("HBO", "hbo.com")
          : new Response(null, { status: 500 });
      }
      return imageResponse();
    });
    vi.stubGlobal("fetch", fetchMock);

    const service = createCreatorLogoService({
      imageCache: createMemoryImageCache(),
      searchIntervalMs: 0,
      retryBaseMs: 0,
    });

    await expect(service.getLogo("HBO Originals")).rejects.toThrow();
    available = true;
    await expect(service.getLogo("HBO Originals")).resolves.not.toBeNull();
  });
});
