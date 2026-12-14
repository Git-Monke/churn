import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn<(request: Request) => Promise<Response>>();
const dispatchEvent = vi.fn<(event: Event) => boolean>();
let client: typeof import("./client");

beforeAll(async () => {
  const NodeRequest = globalThis.Request;
  // Browsers resolve "/api/..." against the page; Node needs an origin.
  vi.stubGlobal(
    "Request",
    class extends NodeRequest {
      constructor(input: string, init?: RequestInit) {
        super(new URL(input, "http://churn.test"), init);
      }
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("window", { dispatchEvent });
  // The client picks up fetch and Request when it is first imported.
  client = await import("./client");
});

beforeEach(() => {
  fetchMock.mockReset();
  dispatchEvent.mockReset();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

function respond(status: number, body: unknown) {
  fetchMock.mockImplementation(
    async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }),
  );
}

function sentRequest(): Request {
  const request = fetchMock.mock.calls[0]?.[0];
  if (!request) throw new Error("No request was sent");
  return request;
}

function sentPath(): string {
  const { pathname, search } = new URL(sentRequest().url);
  return pathname + search;
}

describe("responses", () => {
  it("returns the body", async () => {
    respond(200, { authenticated: false });
    await expect(client.fetchSession()).resolves.toEqual({ authenticated: false });
  });

  it("returns null when there is no content", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(client.logout()).resolves.toBeNull();
  });

  it("throws the server's message, status and code", async () => {
    respond(409, { error: { code: "disk_share_exceeded", message: "Not enough room." } });
    const error = await client.grabMovieRelease(1, { releaseId: "a" }).catch((caught) => caught);
    expect(error).toBeInstanceOf(client.ApiClientError);
    expect(error).toMatchObject({
      message: "Not enough room.",
      status: 409,
      code: "disk_share_exceeded",
    });
  });

  it.each(["<html>Bad gateway</html>", ""])("falls back to the status for %j", async (body) => {
    respond(502, body);
    await expect(client.fetchStatus()).rejects.toMatchObject({
      name: "ApiClientError",
      message: "Request failed with HTTP 502",
      status: 502,
    });
  });
});

describe("signed-out responses", () => {
  const body = { error: { code: "unauthenticated", message: "Sign in." } };

  it("announces a lost session", async () => {
    respond(401, body);
    await expect(client.fetchLibrary()).rejects.toMatchObject({ status: 401 });
    expect(dispatchEvent.mock.calls.map(([event]) => event.type)).toEqual(["churn:unauthorized"]);
  });

  it("does not treat a failed sign-in as one", async () => {
    respond(401, body);
    await expect(client.login({ username: "a", password: "b" })).rejects.toMatchObject({
      status: 401,
    });
    expect(dispatchEvent).not.toHaveBeenCalled();
  });
});

describe("requests", () => {
  beforeEach(() => respond(200, {}));

  it("encodes path and query values", async () => {
    await client.fetchMovie("jellyfin", "a/b?c");
    expect(sentPath()).toBe("/api/library/movies/jellyfin/a%2Fb%3Fc");

    fetchMock.mockClear();
    await client.fetchSearch("tom & jerry");
    expect(new URL(sentRequest().url).searchParams.get("q")).toBe("tom & jerry");
  });

  it("asks for a season or one episode, including Specials", async () => {
    await client.fetchSeasonReleases(7, 0);
    expect(sentPath()).toBe("/api/library/shows/sonarr/7/releases?season=0");

    fetchMock.mockClear();
    await client.refreshEpisodeReleases(7, 0, 3);
    expect(sentRequest().method).toBe("POST");
    expect(sentPath()).toBe("/api/library/shows/sonarr/7/releases/refresh?season=0&episode=3");
  });

  it("leaves the default playback quality out", async () => {
    await client.fetchPlayback("item", { quality: "max" });
    expect(sentPath()).toBe("/api/playback/items/item");

    fetchMock.mockClear();
    await client.fetchPlayback("item", { quality: "low" });
    expect(sentPath()).toBe("/api/playback/items/item?quality=low");
  });

  it("reports extra direct-play formats only for the original quality", async () => {
    vi.stubGlobal("document", {
      createElement: () => ({
        canPlayType: (type: string) => (type.includes("hvc1.1.") ? "probably" : ""),
      }),
    });
    await client.fetchPlayback("item", { quality: "max" });
    expect(new URL(sentRequest().url).searchParams.get("direct")).toBe(
      "mp4-hvc1-main,mkv-hevc-main",
    );

    fetchMock.mockClear();
    await client.fetchPlayback("item", { quality: "low" });
    expect(sentPath()).toBe("/api/playback/items/item?quality=low");
  });

  it("sends JSON bodies", async () => {
    await client.setDiskShareLimit("p1", null);
    expect(sentRequest().method).toBe("PUT");
    expect(sentRequest().headers.get("content-type")).toBe("application/json");
    await expect(sentRequest().json()).resolves.toEqual({ limitBytes: null });
  });
});
