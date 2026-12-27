/**
 * Frontend-only demo mode: serves a signed-in session and a fictional movie
 * library from memory so the UI works without a backend. Enabled with VITE_DEMO=1.
 */

const DEMO_USER = { id: "demo-user", name: "Demo", isAdmin: true };

const DEMO_MOVIE_NAMES = [
  "The Test Pattern",
  "Rainbow Test Card",
  "The Matrix",
  "Inception",
  "Interstellar",
  "The Dark Knight",
  "Pulp Fiction",
  "Dune",
  "Parasite",
  "Quiet Orbit",
  "Glass Meridian",
  "Distant Frequency",
  "After the Monsoon",
  "The Longest Tuesday",
  "Parallel Kitchens",
  "Low Tide Radio",
  "The Quiet Algorithm",
  "Amber Circuit",
  "Borrowed Light",
  "Orbital Garden",
  "A Map of Rain",
  "The Second Sunrise",
  "Chrome Orchard",
  "Night Bus to Vega",
  "Soft Collision",
  "The Memory Trade",
  "Blue Hour Protocol",
  "Echoes in the Wall",
  "The Unfinished City",
  "Satellites at Dusk",
  "Pocket Universe",
  "The Slow Chase",
  "Winter Frequency",
  "Luminous Debt",
  "The Honest Mirror",
  "Concrete Constellations",
  "A Brief Infinity",
  "Neon Pilgrims",
  "The Quiet Heist",
  "Tidal Logic",
  "Room Tone",
  "The Last Render",
  "Glass Antenna",
  "Midnight Assembly",
  "The View From Here",
  "Super 8 Motel",
  "Cloud Chamber",
  "The Long Exposure",
  "Signal to Noise",
  "Paper Moon Motel",
  "The Reverse Horizon",
  "Velvet Terminal",
  "Ocean of Wires",
  "The Sunday Machine",
  "Faint Signals",
  "The Color of Static",
  "Almost Tomorrow",
  "Northern Relay",
  "The Empty Channel",
  "Low Orbit Lullaby",
] as const;

const FEATURED_MOVIES: Record<
  string,
  {
    year: number;
    overview: string;
    rating: number;
    officialRating: string;
    genres: string[];
    runtimeMinutes: number;
    imageUrl: string;
  }
> = {
  "The Matrix": {
    year: 1999,
    overview:
      "A hacker discovers that reality is a simulation and joins a rebellion against the machines that control it.",
    rating: 8.7,
    officialRating: "R",
    genres: ["Action", "Sci-Fi"],
    runtimeMinutes: 136,
    imageUrl: "/the-matrix-poster.jpg",
  },
  Inception: {
    year: 2010,
    overview:
      "A thief who steals secrets through dream-sharing technology is offered a chance at redemption if he can plant an idea in a target's mind.",
    rating: 8.8,
    officialRating: "PG-13",
    genres: ["Action", "Sci-Fi", "Thriller"],
    runtimeMinutes: 148,
    imageUrl: "/inception-poster.jpg",
  },
  Interstellar: {
    year: 2014,
    overview:
      "Explorers travel through a wormhole in search of a new home for humanity as Earth becomes uninhabitable.",
    rating: 8.7,
    officialRating: "PG-13",
    genres: ["Adventure", "Drama", "Sci-Fi"],
    runtimeMinutes: 169,
    imageUrl: "/interstellar-poster.jpg",
  },
  "The Dark Knight": {
    year: 2008,
    overview:
      "Batman faces the Joker, a criminal mastermind who wants to plunge Gotham City into anarchy.",
    rating: 9.0,
    officialRating: "PG-13",
    genres: ["Action", "Crime", "Drama"],
    runtimeMinutes: 152,
    imageUrl: "/the-dark-knight-poster.jpg",
  },
  "Pulp Fiction": {
    year: 1994,
    overview:
      "The lives of two mob hitmen, a boxer, a gangster's wife, and a pair of diner bandits intertwine in four tales of violence and redemption.",
    rating: 8.9,
    officialRating: "R",
    genres: ["Crime", "Drama"],
    runtimeMinutes: 154,
    imageUrl: "/pulp-fiction-poster.jpg",
  },
  Dune: {
    year: 2021,
    overview:
      "A young heir must travel to a dangerous desert planet to protect his family and the future of his people.",
    rating: 7.8,
    officialRating: "PG-13",
    genres: ["Adventure", "Sci-Fi"],
    runtimeMinutes: 155,
    imageUrl: "/dune-poster.jpg",
  },
  Parasite: {
    year: 2019,
    overview:
      "A struggling family gradually infiltrates the household of a wealthy family, with unexpected consequences.",
    rating: 8.5,
    officialRating: "R",
    genres: ["Comedy", "Drama", "Thriller"],
    runtimeMinutes: 132,
    imageUrl: "/parasite-poster.jpg",
  },
};

const DEMO_GENRE_SETS = [
  ["Sample", "Comedy", "Test"],
  ["Drama", "Mystery"],
  ["Sci-Fi", "Thriller"],
  ["Documentary", "Music"],
  ["Comedy", "Romance"],
  ["Horror", "Mystery"],
  ["Adventure", "Family"],
  ["Crime", "Drama"],
  ["Fantasy", "Adventure"],
  ["Drama", "Romance"],
] as const;

const DEMO_PALETTES = [
  ["#1d1b4f", "#6d2b8f", "#e05a3a"],
  ["#101a3a", "#22577a", "#38a3a5"],
  ["#2b0f3a", "#7b2cbf", "#ff6d6d"],
  ["#0f2027", "#203a43", "#2c5364"],
  ["#3a0ca3", "#7209b7", "#f72585"],
  ["#1b263b", "#415a77", "#e0a458"],
  ["#14213d", "#5c677d", "#fca311"],
  ["#003049", "#669bbc", "#fdf0d5"],
  ["#2d1e2f", "#5e4352", "#c9a227"],
  ["#0b132b", "#1c2541", "#5bc0be"],
  ["#3d0c11", "#9e2a2b", "#f2cc8f"],
  ["#1f1d2b", "#4a3f6b", "#c06c84"],
] as const;

function pick<T>(values: readonly T[], index: number): T {
  return values[index % values.length]!;
}

function escapeXml(value: string): string {
  return value.replace(/[<>&"']/g, (character) =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[
      character
    ]!,
  );
}

function wrapTitle(title: string): string[] {
  const words = title.toUpperCase().split(" ");
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && candidate.length > 13) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) {
    lines.push(line);
  }
  return lines.slice(0, 3);
}

function rainbowPoster(): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900" viewBox="0 0 600 900"><defs><linearGradient id="rainbow" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff2d55"/><stop offset="0.17" stop-color="#ff9500"/><stop offset="0.34" stop-color="#ffcc00"/><stop offset="0.5" stop-color="#34c759"/><stop offset="0.67" stop-color="#00c7be"/><stop offset="0.84" stop-color="#0a84ff"/><stop offset="1" stop-color="#af52de"/></linearGradient></defs><rect width="600" height="900" fill="url(#rainbow)"/><rect x="42" y="42" width="516" height="816" rx="22" fill="none" stroke="#ffffff" stroke-opacity="0.5" stroke-width="3"/><text x="300" y="390" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="74" font-weight="700" fill="#ffffff">RAINBOW</text><text x="300" y="470" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="74" font-weight="700" fill="#ffffff">TEST CARD</text><text x="300" y="548" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="24" letter-spacing="7" fill="#ffffff" fill-opacity="0.85">COLOR SAMPLE</text><text x="300" y="790" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="22" letter-spacing="3" fill="#ffffff" fill-opacity="0.7">A FICTIONAL FILM</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function demoPoster(title: string, index: number): string {
  const [from, via, to] = pick(DEMO_PALETTES, index);
  const lines = wrapTitle(title);
  const fontSize = Math.max(...lines.map((line) => line.length)) > 12 ? 54 : 68;
  const lineHeight = 78;
  const startY = 440 - ((lines.length - 1) * lineHeight) / 2;
  const titleText = lines
    .map(
      (line, lineIndex) =>
        `<text x="300" y="${startY + lineIndex * lineHeight}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="${fontSize}" font-weight="700" fill="#ffffff">${escapeXml(line)}</text>`,
    )
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900" viewBox="0 0 600 900"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="0.55" stop-color="${via}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="600" height="900" fill="url(#g)"/><rect x="42" y="42" width="516" height="816" rx="22" fill="none" stroke="#ffffff" stroke-opacity="0.35" stroke-width="3"/>${titleText}<text x="300" y="600" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="24" letter-spacing="7" fill="#ffffff" fill-opacity="0.85">SAMPLE MEDIA</text><text x="300" y="790" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="22" letter-spacing="3" fill="#ffffff" fill-opacity="0.7">A FICTIONAL FILM</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const demoMovies = DEMO_MOVIE_NAMES.map((name, index) => {
  const featured = FEATURED_MOVIES[name];
  const genres = featured?.genres ?? [...pick(DEMO_GENRE_SETS, index)];
  return {
    id: `demo-movie-${index + 1}`,
    name,
    type: "Movie" as const,
    year: featured?.year ?? (index === 0 ? 2026 : 2018 + ((index * 3) % 9)),
    overview:
      featured?.overview ??
      (index === 0
        ? "A fictional film added to exercise the Churn dashboard. Nothing here is real, and no media files exist."
        : `${name} is a fictional ${genres[0]?.toLowerCase() ?? "demo"} film added so the Churn library has plenty to scroll through. Nothing here is real, and no media files exist.`),
    rating:
      featured?.rating ??
      (index === 0 ? 8.1 : Number((6.2 + ((index * 7) % 29) / 10).toFixed(1))),
    officialRating: featured?.officialRating ?? pick(["PG", "PG-13", "R", "G"], index),
    genres,
    runtimeMinutes:
      featured?.runtimeMinutes ?? (index === 0 ? 118 : 86 + ((index * 13) % 67)),
    imageUrl:
      featured?.imageUrl ??
      (index === 0
        ? "/demo-poster.svg"
        : name === "Rainbow Test Card"
          ? rainbowPoster()
          : demoPoster(name, index)),
    addedAt: new Date(
      Date.UTC(2026, 11, 27, 12) - index * 3 * 60 * 60 * 1000,
    ).toISOString(),
    addedBy: { id: DEMO_USER.id, name: DEMO_USER.name },
  };
});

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

    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const path = url.pathname;
    const now = new Date().toISOString();

    if (path === "/api/auth/session") {
      return json(sessionPayload());
    }
    if (path === "/api/auth/logout") {
      return new Response(null, { status: 204 });
    }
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
            version: "10.11.11 (demo)",
          },
          {
            id: "sonarr",
            name: "Sonarr",
            url: "#",
            state: "unconfigured",
            detail: "Demo mode",
          },
          {
            id: "radarr",
            name: "Radarr",
            url: "#",
            state: "unconfigured",
            detail: "Demo mode",
          },
        ],
      });
    }

    if (path === "/api/activity") {
      return json({
        checkedAt: now,
        services: [{ id: "qbittorrent", state: "ok", count: 0 }],
        items: [],
        total: 0,
      });
    }

    if (path === "/api/search") {
      const query = (url.searchParams.get("q") ?? "").trim();
      const needle = query.toLowerCase();
      const results = demoMovies
        .map((movie, index) => ({ movie, index }))
        .filter(
          ({ movie }) =>
            needle.length === 0 || movie.name.toLowerCase().includes(needle),
        )
        .slice(0, 24)
        .map(({ movie, index }) => ({
          key: movie.id,
          kind: "movie" as const,
          service: "radarr" as const,
          title: movie.name,
          year: movie.year,
          overview: movie.overview,
          rating: movie.rating,
          votes: 12_000 + index * 137,
          certification: movie.officialRating,
          runtimeMinutes: movie.runtimeMinutes,
          genres: movie.genres,
          imdbId: `tt${9_000_000 + index}`,
          imageUrl: movie.imageUrl,
          inLibrary: true,
          available: true,
        }));
      return json({
        query,
        searchedAt: now,
        results,
        services: [
          { id: "radarr", state: "ok", count: results.length },
          { id: "sonarr", state: "ok", count: 0 },
        ],
      });
    }

    if (path === "/api/discover") {
      const kind = url.searchParams.get("kind");
      const genre = url.searchParams.get("genre");
      const minVotes = Number(url.searchParams.get("minVotes") ?? 0);
      const minRating = Number(url.searchParams.get("minRating") ?? 0);
      const page = Math.max(1, Number(url.searchParams.get("page") ?? 1) || 1);
      const pageSize = Math.max(
        1,
        Number(url.searchParams.get("pageSize") ?? 30) || 30,
      );
      const all = demoMovies
        .map((movie, index) => ({ movie, index }))
        .filter(({ movie, index }) => {
          const matchesKind = kind === null || kind === "movie";
          const matchesGenre =
            genre === null || (movie.genres as readonly string[]).includes(genre);
          return (
            matchesKind &&
            matchesGenre &&
            12_000 + index * 137 >= minVotes &&
            movie.rating >= minRating
          );
        });
      const start = (page - 1) * pageSize;
      const results = all.slice(start, start + pageSize).map(({ movie, index }) => ({
        key: movie.id,
        kind: "movie" as const,
        imdbId: `tt${9_000_000 + index}`,
        title: movie.name,
        year: movie.year,
        rating: movie.rating,
        votes: 12_000 + index * 137,
        genres: movie.genres,
        imageUrl: movie.imageUrl,
        inLibrary: false,
      }));
      return json({
        results,
        total: all.length,
        page,
        pageCount: Math.max(1, Math.ceil(all.length / pageSize)),
        genres: [...new Set(demoMovies.flatMap((movie) => movie.genres))],
      });
    }

    if (path === "/api/library/requested") {
      return json({ checkedAt: now, services: [], items: [], total: 0 });
    }

    if (path === "/api/library/resume") {
      return json({ source: "jellyfin", state: "ok", items: [] });
    }

    const playbackPath = path.match(/^\/api\/playback\/items\/([^/]+)$/);
    if (playbackPath) {
      const movie = demoMovies.find(
        (candidate) => candidate.id === decodeURIComponent(playbackPath[1]!),
      );
      if (movie) {
        return json({
          state: "ok",
          item: {
            id: movie.id,
            type: "Movie",
            name: movie.name,
            year: movie.year,
            officialRating: movie.officialRating,
            overview: movie.overview,
            imageUrl: movie.imageUrl,
            runtimeTicks: movie.runtimeMinutes * 600_000_000,
            played: false,
            streamUrl: "/demo-video.mp4",
            downloadUrl: "/demo-video.mp4",
            client: "web",
            directPlay: true,
            playbackMethod: "direct",
            quality: "max",
            qualities: [{ id: "max", label: "Max", detail: "Original" }],
            audioTracks: [],
            subtitles: [],
          },
        });
      }
    }

    if (path === "/api/library") {
      return json({
        source: "jellyfin",
        state: "ok",
        items: demoMovies,
        total: demoMovies.length,
      });
    }

    const moviePath = path.match(
      /^\/api\/library\/movies\/jellyfin\/([^/]+)(\/download)?$/,
    );
    if (moviePath) {
      const movie = demoMovies.find(
        (candidate) => candidate.id === decodeURIComponent(moviePath[1]!),
      );
      if (movie) {
        if (moviePath[2]) {
          return json({ checkedAt: now, ready: true });
        }
        return json({
          source: "jellyfin",
          state: "ok",
          jellyfinId: movie.id,
          movie: {
            title: movie.name,
            year: movie.year,
            overview: movie.overview,
            rating: movie.rating,
            runtimeMinutes: movie.runtimeMinutes,
            imageUrl: movie.imageUrl,
          },
        });
      }
    }

    if (method === "GET" && path.startsWith("/api/")) {
      return json(
        { error: { code: "demo_unavailable", message: "Not available in demo mode" } },
        404,
      );
    }

    return json(
      { error: { code: "demo_unavailable", message: "Not available in demo mode" } },
      404,
    );
  };
}

installDemoApi();
