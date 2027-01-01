import Fastify from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { AppConfig } from "../src/config.js";
import { delayedLibraryRefresh } from "../src/routes/requested.js";

const config = {
  requestTimeoutMs: 500,
  services: { jellyfin: { id: "jellyfin", name: "Jellyfin", url: "http://jellyfin.test:8096", apiKey: "key" } },
} as unknown as AppConfig;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("asks Jellyfin once more, and not after the server has closed", async () => {
  const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
  const app = Fastify();
  const refreshAgain = delayedLibraryRefresh(app, config);

  refreshAgain();
  await vi.advanceTimersByTimeAsync(1_500);
  expect(fetchMock).toHaveBeenCalledTimes(1);

  refreshAgain();
  await app.close();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("closes only when a refresh that has begun is over", async () => {
  let answer: (response: Response) => void = () => {};
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
  const app = Fastify();
  delayedLibraryRefresh(app, config)();
  await vi.advanceTimersByTimeAsync(1_500);

  let closed = false;
  const closing = app.close().then(() => { closed = true; });
  await new Promise((resolve) => setImmediate(resolve));
  expect(closed).toBe(false);
  answer(new Response(null, { status: 204 }));
  await closing;
  expect(closed).toBe(true);
});
