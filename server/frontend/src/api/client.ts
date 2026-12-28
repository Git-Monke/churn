import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/browser";
import createClient from "openapi-fetch";

import { directFormatsParam } from "@/lib/playback-support";

import type { components, paths } from "./generated/openapi";
import type {
  AddIndexerInput,
  CreateRequestInput,
  GrabMovieReleaseInput,
  GrabShowReleaseInput,
  LoginInput,
  PasskeyEnrollInput,
  PasswordChangeInput,
  PlaybackQuality,
  PlaybackReport,
  ProfileLoginInput,
  ShowSource,
} from "./types";

type Schemas = components["schemas"];
type ArrService = "sonarr" | "radarr";
type MovieSource = "jellyfin" | "radarr";

export class ApiClientError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
  }
}

const api = createClient<paths>({ baseUrl: "/api", headers: { accept: "application/json" } });

api.use({
  onResponse({ response, schemaPath }) {
    // A failed sign-in is not an expired session.
    if (response.status === 401 && schemaPath !== "/auth/login") {
      window.dispatchEvent(new Event("churn:unauthorized"));
    }
  },
});

interface ApiResult<T> {
  data?: T;
  error?: unknown;
  response: Response;
}

/** The response body, or an `ApiClientError` carrying the server's message. */
async function unwrap<T>(request: Promise<ApiResult<T>>): Promise<T> {
  const { data, error, response } = await request;
  if (!response.ok) {
    const details = isErrorEnvelope(error) ? error.error : undefined;
    throw new ApiClientError(
      details?.message ?? `Request failed with HTTP ${response.status}`,
      response.status,
      details?.code,
    );
  }
  return data as T;
}

/** For routes that answer 204. */
async function unwrapEmpty(request: Promise<ApiResult<unknown>>): Promise<null> {
  await unwrap(request);
  return null;
}

function isErrorEnvelope(value: unknown): value is { error: { code?: string; message?: string } } {
  return (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    typeof value.error === "object" &&
    value.error !== null
  );
}

// Sign-in

export const fetchSession = () => unwrap(api.GET("/auth/session"));

export const login = (input: LoginInput) => unwrap(api.POST("/auth/login", { body: input }));

export const logout = () => unwrapEmpty(api.POST("/auth/logout"));

export const fetchProfiles = () => unwrap(api.GET("/auth/profiles"));

export const profileLogin = (input: ProfileLoginInput) =>
  unwrap(api.POST("/auth/profile-login", { body: input }));

export const changePassword = (input: PasswordChangeInput) =>
  unwrap(api.POST("/auth/profile-password", { body: input }));

// Passkeys. The contract describes WebAuthn messages more loosely than
// SimpleWebAuthn, which produces and checks them, so its types are used here.

export const fetchPasskeyAvailability = () => unwrap(api.GET("/auth/passkeys/available"));

export const fetchPasskeys = () => unwrap(api.GET("/auth/passkeys"));

export const beginPasskeyLogin = async () =>
  (await unwrap(
    api.POST("/auth/passkeys/authenticate/options"),
  )) as PublicKeyCredentialRequestOptionsJSON;

export const finishPasskeyLogin = (credential: AuthenticationResponseJSON) =>
  unwrap(
    api.POST("/auth/passkeys/authenticate/verify", {
      body: credential as Schemas["PasskeyAuthenticationResult"],
    }),
  );

export const beginPasskeyRegistration = async (input: PasskeyEnrollInput) =>
  (await unwrap(
    api.POST("/auth/passkeys/register/options", { body: input }),
  )) as PublicKeyCredentialCreationOptionsJSON;

export const finishPasskeyRegistration = (credential: RegistrationResponseJSON) =>
  unwrap(
    api.POST("/auth/passkeys/register/verify", {
      body: credential as Schemas["PasskeyRegistrationResult"],
    }),
  );

export const cancelPasskeyRegistration = () =>
  unwrapEmpty(api.POST("/auth/passkeys/register/cancel"));

export const removePasskey = (id: string) =>
  unwrapEmpty(api.DELETE("/auth/passkeys/{id}", { params: { path: { id } } }));

export const updatePasskeyOrigin = (origin: string) =>
  unwrap(api.PUT("/auth/passkeys/origin", { body: { origin } }));

// People

export const fetchManagedProfiles = () => unwrap(api.GET("/profiles"));

export const createProfile = (name: string) => unwrap(api.POST("/profiles", { body: { name } }));

export const resetProfilePin = (id: string) =>
  unwrap(api.POST("/profiles/{id}/pin", { params: { path: { id } } }));

export const deleteProfile = (id: string) =>
  unwrapEmpty(api.DELETE("/profiles/{id}", { params: { path: { id } } }));

// Status

export const fetchStatus = () => unwrap(api.GET("/status"));

export const fetchStats = () => unwrap(api.GET("/stats"));

export const fetchVpnStatus = () => unwrap(api.GET("/vpn"));

export const fetchActivity = () => unwrap(api.GET("/activity"));

// Library

export const fetchLibrary = () => unwrap(api.GET("/library"));

export const fetchResume = () => unwrap(api.GET("/library/resume"));

export const fetchRequestedLibrary = () => unwrap(api.GET("/library/requested"));

export const cancelLibraryItem = (service: ArrService, id: number) =>
  unwrap(
    api.DELETE("/library/requested/{service}/{id}", {
      params: { path: { service, id: String(id) } },
    }),
  );

export const cancelJellyfinLibraryItem = (itemId: string) =>
  unwrap(api.DELETE("/library/jellyfin/{itemId}", { params: { path: { itemId } } }));

// Search and requests

export const fetchSearch = (query: string) =>
  unwrap(api.GET("/search", { params: { query: { q: query } } }));

export const fetchDiscover = (
  filters: {
    kind?: "movie" | "series";
    genre?: string;
    minVotes?: number;
    minRating?: number;
    year?: number;
    page?: number;
    pageSize?: number;
  } = {},
) =>
  unwrap(
    api.GET("/discover", {
      params: {
        query: {
          ...(filters.kind ? { kind: filters.kind } : {}),
          ...(filters.genre ? { genre: filters.genre } : {}),
          ...(filters.minVotes === undefined ? {} : { minVotes: String(filters.minVotes) }),
          ...(filters.minRating === undefined ? {} : { minRating: String(filters.minRating) }),
          ...(filters.year === undefined ? {} : { year: String(filters.year) }),
          ...(filters.page === undefined ? {} : { page: String(filters.page) }),
          ...(filters.pageSize === undefined ? {} : { pageSize: String(filters.pageSize) }),
        },
      },
    }),
  );

export const fetchRequestOptions = () => unwrap(api.GET("/requests/options"));

export const createRequest = (input: CreateRequestInput) =>
  unwrap(api.POST("/requests", { body: input }));

// Movies

export const fetchMovie = (source: MovieSource, id: string) =>
  unwrap(api.GET("/library/movies/{source}/{id}", { params: { path: { source, id } } }));

export const fetchMovieDownload = (source: MovieSource, id: string) =>
  unwrap(api.GET("/library/movies/{source}/{id}/download", { params: { path: { source, id } } }));

export const cancelMovieDownload = (source: MovieSource, id: string) =>
  unwrap(
    api.DELETE("/library/movies/{source}/{id}/download", { params: { path: { source, id } } }),
  );

export const fetchMovieReleases = (movieId: number) =>
  unwrap(
    api.GET("/library/movies/{id}/releases", { params: { path: { id: String(movieId) } } }),
  );

export const refreshMovieReleases = (movieId: number) =>
  unwrap(
    api.POST("/library/movies/{id}/releases/refresh", {
      params: { path: { id: String(movieId) } },
    }),
  );

export const grabMovieRelease = (movieId: number, input: GrabMovieReleaseInput) =>
  unwrap(
    api.POST("/library/movies/{id}/releases/grab", {
      params: { path: { id: String(movieId) } },
      body: input,
    }),
  );

// Shows

export const fetchShow = (source: ShowSource, id: string) =>
  unwrap(api.GET("/library/shows/{source}/{id}", { params: { path: { source, id } } }));

export const fetchShowDownloads = (source: ShowSource, id: string) =>
  unwrap(api.GET("/library/shows/{source}/{id}/downloads", { params: { path: { source, id } } }));

export const cancelEpisodeDownload = (
  seriesId: number,
  seasonNumber: number,
  episodeNumber: number,
) =>
  unwrap(
    api.DELETE("/library/shows/{source}/{id}/episodes/{season}/{episode}/download", {
      params: {
        path: {
          source: "sonarr",
          id: String(seriesId),
          season: String(seasonNumber),
          episode: String(episodeNumber),
        },
      },
    }),
  );

/** Parameters for one season's releases, or one episode's. */
function showReleaseParams(seriesId: number, seasonNumber: number, episodeNumber?: number) {
  return {
    path: { source: "sonarr" as const, id: String(seriesId) },
    query: {
      season: String(seasonNumber),
      episode: episodeNumber === undefined ? undefined : String(episodeNumber),
    },
  };
}

export const fetchSeasonReleases = (seriesId: number, seasonNumber: number) =>
  unwrap(
    api.GET("/library/shows/{source}/{id}/releases", {
      params: showReleaseParams(seriesId, seasonNumber),
    }),
  );

export const refreshSeasonReleases = (seriesId: number, seasonNumber: number) =>
  unwrap(
    api.POST("/library/shows/{source}/{id}/releases/refresh", {
      params: showReleaseParams(seriesId, seasonNumber),
    }),
  );

export const fetchEpisodeReleases = (
  seriesId: number,
  seasonNumber: number,
  episodeNumber: number,
) =>
  unwrap(
    api.GET("/library/shows/{source}/{id}/releases", {
      params: showReleaseParams(seriesId, seasonNumber, episodeNumber),
    }),
  );

export const refreshEpisodeReleases = (
  seriesId: number,
  seasonNumber: number,
  episodeNumber: number,
) =>
  unwrap(
    api.POST("/library/shows/{source}/{id}/releases/refresh", {
      params: showReleaseParams(seriesId, seasonNumber, episodeNumber),
    }),
  );

export const grabShowRelease = (source: "sonarr", id: string, input: GrabShowReleaseInput) =>
  unwrap(
    api.POST("/library/shows/{source}/{id}/releases/grab", {
      params: { path: { source, id } },
      body: input,
    }),
  );

// Playback

export const fetchPlayback = (
  itemId: string,
  { quality, audio, subtitle }: { quality?: PlaybackQuality; audio?: number; subtitle?: number } = {},
) =>
  unwrap(
    api.GET("/playback/items/{itemId}", {
      params: {
        path: { itemId },
        query: {
          ...(quality === undefined || quality === "max"
            ? { direct: directFormatsParam(itemId) }
            : { quality }),
          audio: audio?.toString(),
          subtitle: subtitle?.toString(),
        },
      },
    }),
  );

export const reportPlaybackStart = (itemId: string, body: PlaybackReport) =>
  unwrapEmpty(api.POST("/playback/items/{itemId}/start", { params: { path: { itemId } }, body }));

export const reportPlaybackProgress = (itemId: string, body: PlaybackReport) =>
  unwrapEmpty(
    api.POST("/playback/items/{itemId}/progress", { params: { path: { itemId } }, body }),
  );

export const reportPlaybackStop = (itemId: string, body: PlaybackReport) =>
  unwrapEmpty(api.POST("/playback/items/{itemId}/stop", { params: { path: { itemId } }, body }));

// Indexers

export const fetchIndexers = () => unwrap(api.GET("/indexers"));

export const fetchIndexerCatalog = () => unwrap(api.GET("/indexers/catalog"));

export const addIndexer = (input: AddIndexerInput) =>
  unwrap(api.POST("/indexers", { body: input }));

export const setIndexerEnabled = (id: number, enabled: boolean) =>
  unwrap(api.PATCH("/indexers/{id}", { params: { path: { id: String(id) } }, body: { enabled } }));

export const testIndexer = (id: number) =>
  unwrap(api.POST("/indexers/{id}/test", { params: { path: { id: String(id) } } }));

export const removeIndexer = (id: number) =>
  unwrapEmpty(api.DELETE("/indexers/{id}", { params: { path: { id: String(id) } } }));

// Disk share

export const fetchDiskShare = () => unwrap(api.GET("/disk-share"));

export const fetchDeleteSuggestions = (service: ArrService, arrId: number) =>
  unwrap(
    api.GET("/disk-share/suggestions", { params: { query: { service, id: String(arrId) } } }),
  );

export const fetchDiskShareAdmin = () => unwrap(api.GET("/disk-share/admin"));

export const updateDiskShareSettings = (input: { enabled: boolean }) =>
  unwrap(api.PUT("/disk-share/settings", { body: input }));

export const setDiskShareLimit = (profileId: string, limitBytes: number | null) =>
  unwrap(
    api.PUT("/disk-share/users/{profileId}", {
      params: { path: { profileId } },
      body: { limitBytes },
    }),
  );

// Device pairing. The preview must never consume the single-use device token.
export const fetchPairingDetails = (code: string) =>
  unwrap(api.GET("/tv/pair/{code}/details", { params: { path: { code } } }));
export const previewPairing = (code: string, token: string) =>
  unwrap(api.GET("/tv/pair/{code}/preview", { params: { path: { code }, header: { "x-churn-pair-token": token } } }));
export const approvePairing = (code: string) =>
  unwrap(api.POST("/tv/pair/{code}/approve", { params: { path: { code } } }));
export const denyPairing = (code: string) =>
  unwrapEmpty(api.POST("/tv/pair/{code}/deny", { params: { path: { code } } }));
export const fetchPairedDevices = () => unwrap(api.GET("/tv/devices"));
export const revokePairedDevice = (id: string) =>
  unwrapEmpty(api.DELETE("/tv/devices/{id}", { params: { path: { id } } }));
