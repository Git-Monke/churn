/**
 * Minimal frontend demo session: lets the app sign in without a backend but
 * serves an empty library. Real content comes from the API when demo mode is
 * disabled.
 */
const DEMO_USER = { id: "demo-user", name: "Demo", isAdmin: true };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function sessionPayload() {
  return {
    authenticated: true as const,
    user: DEMO_USER,
    kind: "admin" as const,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
}

export function installDemoApi(): void {
  if (import.meta.env.VITE_DEMO !== "1") {
    return;
  }

  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const requestUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const url = new URL(requestUrl, window.location.origin);
    if (!url.pathname.startsWith("/api/")) {
      return originalFetch(input, init);
    }

    const now = new Date().toISOString();
    const path = url.pathname;

    if (path === "/api/auth/session") return json(sessionPayload());
    if (path === "/api/auth/logout") return new Response(null, { status: 204 });
    if (path === "/api/auth/login" || path === "/api/auth/profile-login") {
      return json(sessionPayload());
    }
    if (path === "/api/auth/profiles") {
      return json([{ id: "demo", name: "Demo", passwordSet: true }]);
    }
    if (path === "/api/auth/passkeys/available") {
      return json({ available: false, configured: false });
    }

    if (path === "/api/status") {
      return json({
        checkedAt: now,
        services: [
          {
            id: "jellyfin",
            name: "Jellyfin",
            url: "#",
            state: "ok",
            version: "demo",
          },
          { id: "sonarr", name: "Sonarr", url: "#", state: "unconfigured" },
          { id: "radarr", name: "Radarr", url: "#", state: "unconfigured" },
        ],
      });
    }
    if (path === "/api/library") {
      return json({ source: "jellyfin", state: "ok", items: [], total: 0 });
    }
    if (path === "/api/library/requested") {
      return json({ checkedAt: now, services: [], items: [], total: 0 });
    }
    if (path === "/api/library/resume") {
      return json({ source: "jellyfin", state: "ok", items: [] });
    }
    if (path === "/api/activity") {
      return json({
        checkedAt: now,
        services: [],
        items: [],
        total: 0,
      });
    }
    if (path === "/api/search") {
      return json({
        query: url.searchParams.get("q") ?? "",
        searchedAt: now,
        results: [],
        services: [],
      });
    }
    if (path === "/api/discover") {
      return json({
        results: [],
        total: 0,
        page: 1,
        pageCount: 1,
        genres: [],
      });
    }

    return json(
      { error: { code: "demo_unavailable", message: "Not available in demo mode" } },
      404,
    );
  };
}

installDemoApi();
