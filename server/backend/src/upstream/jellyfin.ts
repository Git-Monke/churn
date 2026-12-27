import { latestAddedAt } from "../added-at.js";
import type { ServiceConfig } from "../config.js";
import { UpstreamError } from "../errors.js";
import { fetchJson, fetchWithTimeout, upstreamResponseError } from "../http.js";
import type { LibraryItem } from "../types.js";

export interface JellyfinPublicInfo {
  ServerName?: string;
  Version?: string;
  StartupWizardCompleted?: boolean;
}

export interface JellyfinSystemInfo extends JellyfinPublicInfo {
  OperatingSystemDisplayName?: string;
}

export interface JellyfinUserPolicy {
  IsAdministrator?: boolean;
  IsDisabled?: boolean;
}

export interface JellyfinUser {
  Id?: string;
  Name?: string;
  /** A user without a secret cannot sign in through churn. */
  HasPassword?: boolean;
  Policy?: JellyfinUserPolicy;
}

export interface JellyfinAuthenticationResult {
  User?: JellyfinUser;
  AccessToken?: string;
  ServerId?: string;
}

/** Jellyfin's Quick Connect state for one sign-in attempt. */
export interface JellyfinQuickConnectResult {
  Authenticated?: boolean;
  /** Proves the attempt is ours when exchanging it for a token. Keep private. */
  Secret?: string;
  /** What a signed-in user authorizes. */
  Code?: string;
  DeviceId?: string;
}

export interface JellyfinTrickplayInfo {
  Width: number;
  Height: number;
  TileWidth: number;
  TileHeight: number;
  ThumbnailCount: number;
  Interval: number;
}

export interface JellyfinItem {
  Id?: string;
  Name?: string;
  Type?: string;
  ProductionYear?: number;
  RunTimeTicks?: number;
  CommunityRating?: number;
  OfficialRating?: string;
  Genres?: string[];
  Studios?: Array<{ Name?: string }>;
  Overview?: string;
  PremiereDate?: string;
  /** When Jellyfin added the file; only returned when the query asks for it. */
  DateCreated?: string;
  /** When a series last gained an episode; only returned when asked for. */
  DateLastMediaAdded?: string;
  ParentIndexNumber?: number;
  IndexNumber?: number;
  SeriesName?: string;
  SeriesId?: string;
  /** Only returned when the query asks for the Path field. */
  Path?: string;
  ProviderIds?: Record<string, string>;
  UserData?: {
    PlaybackPositionTicks?: number;
    /** Jellyfin's own percentage; present on resume-list items. */
    PlayedPercentage?: number;
    Played?: boolean;
    PlayCount?: number;
    LastPlayedDate?: string;
  };
  ImageTags?: {
    Primary?: string;
  };
  BackdropImageTags?: string[];
  /** Poster tag of the series an episode belongs to. */
  SeriesPrimaryImageTag?: string;
  /** Keyed by media source id, then thumbnail width as a decimal string. */
  Trickplay?: Record<string, Record<string, JellyfinTrickplayInfo>>;
}

export interface JellyfinMediaStream {
  Type?: string;
  /** Jellyfin/ffmpeg stream index; subtitle delivery addresses tracks by it. */
  Index?: number;
  Codec?: string;
  /** Container sample entry, e.g. `hvc1` or `hev1`; absent in Matroska. */
  CodecTag?: string;
  /** Codec profile as ffprobe names it, e.g. `High` or `Main 10`. */
  Profile?: string;
  BitDepth?: number;
  Language?: string;
  /** Track name from the container tag, e.g. `English [SDH]`. */
  Title?: string;
  DisplayTitle?: string;
  IsExternal?: boolean;
  IsDefault?: boolean;
  IsForced?: boolean;
  BitRate?: number;
  Width?: number;
  Height?: number;
  Channels?: number;
  VideoRange?: string;
  /** `DOVI` means Dolby Vision without a base layer other players can show. */
  VideoRangeType?: string;
}

export interface JellyfinMediaSource {
  Id?: string;
  Name?: string;
  Container?: string;
  Bitrate?: number;
  SupportsDirectPlay?: boolean;
  SupportsDirectStream?: boolean;
  SupportsTranscoding?: boolean;
  MediaStreams?: JellyfinMediaStream[];
}

export interface PlaybackInfoResponse {
  MediaSources?: JellyfinMediaSource[];
  PlaySessionId?: string;
}

export interface PlaybackStartInfo {
  ItemId: string;
  MediaSourceId?: string;
  PlaySessionId?: string;
  PositionTicks?: number;
  CanSeek: boolean;
  IsPaused: boolean;
  IsMuted: boolean;
  PlayMethod: "DirectPlay" | "Transcode";
}

export interface PlaybackProgressInfo extends PlaybackStartInfo {}

export interface PlaybackStopInfo {
  ItemId: string;
  MediaSourceId?: string;
  PlaySessionId?: string;
  PositionTicks?: number;
  Failed: boolean;
}

interface JellyfinItemsResponse {
  Items?: JellyfinItem[];
  TotalRecordCount?: number;
}

export type JellyfinImageType = "Primary" | "Backdrop";

export interface JellyfinImageQuery {
  /** Defaults to the poster/thumbnail (`Primary`). */
  type?: JellyfinImageType;
  tag?: string;
  maxWidth?: number;
  maxHeight?: number;
}

export interface JellyfinImage {
  body: Buffer;
  contentType: string;
}

const CLIENT_NAME = "Churn";
const DEVICE_NAME = "Churn Web";
const DEFAULT_DEVICE_ID = "churn-web";
const CLIENT_VERSION = "0.1.0";

export interface JellyfinClientOptions {
  /** Unique per Churn session so Jellyfin never revokes another login. */
  deviceId?: string;
  deviceName?: string;
}

const LIBRARY_QUERY = new URLSearchParams({
  // Recurse so movies Jellyfin nests under a folder item are still listed. That
  // happens when a movie folder holds more than one video (a second release of
  // the same movie, for example): Jellyfin turns the folder itself into a
  // `Folder` item and puts the movies underneath it. A non-recursive query then
  // only returns the folder, and churn's library/search would miss the movie.
  Recursive: "true",
  IncludeItemTypes: "Movie,Series",
  SortBy: "SortName",
  SortOrder: "Ascending",
  Fields:
    "ProductionYear,RunTimeTicks,CommunityRating,OfficialRating,Genres,Overview,ProviderIds,DateCreated,DateLastMediaAdded",
  ImageTypeLimit: "1",
  EnableImageTypes: "Primary",
});
const DETAIL_FIELDS =
  "ProductionYear,RunTimeTicks,CommunityRating,OfficialRating,Genres,Studios,Overview,ProviderIds,PremiereDate,Trickplay";
const RESUME_FIELDS =
  "RunTimeTicks,SeriesId,ParentIndexNumber,IndexNumber,ImageTags,BackdropImageTags,SeriesPrimaryImageTag";

export function createJellyfinClient(
  config: ServiceConfig,
  timeoutMs: number,
  token: string | undefined = config.apiKey,
  options: JellyfinClientOptions = {},
) {
  const deviceId = options.deviceId ?? DEFAULT_DEVICE_ID;
  const deviceName = options.deviceName ?? DEVICE_NAME;
  const authorizationHeader = `MediaBrowser Client="${CLIENT_NAME}", Device="${deviceName}", DeviceId="${deviceId}", Version="${CLIENT_VERSION}"`;

  const deviceHeaders = (): Record<string, string> => ({
    "X-Emby-Client": CLIENT_NAME,
    "X-Emby-Device-Name": deviceName,
    "X-Emby-Device-Id": deviceId,
    "X-Emby-Client-Version": CLIENT_VERSION,
  });

  const authHeaders = (): Record<string, string> =>
    token ? { "X-Emby-Token": token, ...deviceHeaders() } : deviceHeaders();

  const listAllItems = async (params: Record<string, string>): Promise<JellyfinItem[]> => {
    if (!token) {
      throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
    }
    const query = new URLSearchParams({
      Recursive: "true",
      EnableImages: "false",
      EnableTotalRecordCount: "false",
      ...params,
    });
    const response = await fetchJson<JellyfinItemsResponse>(
      "jellyfin",
      `${config.url}/Items?${query.toString()}`,
      { timeoutMs, headers: authHeaders() },
    );
    return response.Items ?? [];
  };

  const postNoContent = async (url: string, body: unknown): Promise<void> => {
    if (!token) {
      throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
    }
    const response = await fetchWithTimeout(
      "jellyfin",
      url,
      {
        method: "POST",
        headers: { ...authHeaders(), "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      timeoutMs,
    );
    if (!response.ok) {
      throw await upstreamResponseError("jellyfin", response);
    }
  };

  return {
    async authenticate(username: string, password: string): Promise<JellyfinAuthenticationResult> {
      return fetchJson<JellyfinAuthenticationResult>(
        "jellyfin",
        `${config.url}/Users/AuthenticateByName`,
        {
          timeoutMs,
          method: "POST",
          headers: { Authorization: authorizationHeader, ...deviceHeaders() },
          body: { Username: username, Pw: password },
        },
      );
    },

    /** Whether Jellyfin's Quick Connect is turned on. Public in Jellyfin. */
    async isQuickConnectEnabled(): Promise<boolean> {
      return fetchJson<boolean>("jellyfin", `${config.url}/QuickConnect/Enabled`, {
        timeoutMs,
        headers: deviceHeaders(),
      });
    },

    /**
     * Start a Quick Connect sign-in for this client's device. The device id and
     * name given to `createJellyfinClient` become the new session's.
     */
    async initiateQuickConnect(): Promise<JellyfinQuickConnectResult> {
      return fetchJson<JellyfinQuickConnectResult>("jellyfin", `${config.url}/QuickConnect/Initiate`, {
        timeoutMs,
        method: "POST",
        headers: { Authorization: authorizationHeader, ...deviceHeaders() },
      });
    },

    /** Authorize a Quick Connect code as the user this client's token belongs to. */
    async authorizeQuickConnect(code: string, userId: string): Promise<boolean> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "A Jellyfin user token is required");
      }
      const query = new URLSearchParams({ code, userId });
      return fetchJson<boolean>("jellyfin", `${config.url}/QuickConnect/Authorize?${query.toString()}`, {
        timeoutMs,
        method: "POST",
        headers: authHeaders(),
      });
    },

    /** Exchange an authorized Quick Connect secret for the device's own Jellyfin session. */
    async authenticateWithQuickConnect(secret: string): Promise<JellyfinAuthenticationResult> {
      return fetchJson<JellyfinAuthenticationResult>(
        "jellyfin",
        `${config.url}/Users/AuthenticateWithQuickConnect`,
        {
          timeoutMs,
          method: "POST",
          headers: { Authorization: authorizationHeader, ...deviceHeaders() },
          body: { Secret: secret },
        },
      );
    },

    async currentUser(): Promise<JellyfinUser> {
      return fetchJson<JellyfinUser>("jellyfin", `${config.url}/Users/Me`, {
        timeoutMs,
        headers: authHeaders(),
      });
    },

    async logout(accessToken: string): Promise<void> {
      await fetchWithTimeout(
        "jellyfin",
        `${config.url}/Sessions/Logout`,
        {
          method: "POST",
          headers: { "X-Emby-Token": accessToken, ...deviceHeaders() },
        },
        timeoutMs,
      );
    },

    /** Every Jellyfin user, with policy flags. Requires an admin API key or token. */
    async listUsers(): Promise<JellyfinUser[]> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
      }
      return fetchJson<JellyfinUser[]>("jellyfin", `${config.url}/Users`, {
        headers: authHeaders(),
        timeoutMs,
      });
    },

    /** Create a Jellyfin user. Requires an admin API key or token. */
    async createUser(name: string, password: string): Promise<JellyfinUser> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
      }
      return fetchJson<JellyfinUser>("jellyfin", `${config.url}/Users/New`, {
        method: "POST",
        body: { Name: name, Password: password },
        headers: authHeaders(),
        timeoutMs,
      });
    },

    /**
     * Change a user's password. With a user token, `currentPassword` proves the
     * old credential. With an admin API key, omit it to reset the password.
     */
    async setUserPassword(
      jellyfinUserId: string,
      newPassword: string,
      options: { currentPassword?: string } = {},
    ): Promise<void> {
      const body: Record<string, string> = { NewPw: newPassword };
      if (options.currentPassword !== undefined) {
        body.CurrentPw = options.currentPassword;
      }
      await postNoContent(
        `${config.url}/Users/${encodeURIComponent(jellyfinUserId)}/Password`,
        body,
      );
    },

    /** Delete a Jellyfin user, revoking its tokens and watch state. */
    async deleteUser(jellyfinUserId: string): Promise<void> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
      }
      const response = await fetchWithTimeout(
        "jellyfin",
        `${config.url}/Users/${encodeURIComponent(jellyfinUserId)}`,
        { method: "DELETE", headers: authHeaders() },
        timeoutMs,
      );
      if (!response.ok) {
        throw await upstreamResponseError("jellyfin", response);
      }
    },

    async getPublicInfo(): Promise<JellyfinPublicInfo> {
      return fetchJson<JellyfinPublicInfo>("jellyfin", `${config.url}/System/Info/Public`, {
        timeoutMs,
      });
    },

    async getSystemInfo(): Promise<JellyfinSystemInfo> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
      }
      return fetchJson<JellyfinSystemInfo>("jellyfin", `${config.url}/System/Info`, {
        timeoutMs,
        headers: authHeaders(),
      });
    },

    async listUserViews(userId: string): Promise<JellyfinItem[]> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
      }
      const response = await fetchJson<JellyfinItemsResponse>(
        "jellyfin",
        `${config.url}/Users/${encodeURIComponent(userId)}/Views`,
        { timeoutMs, headers: authHeaders() },
      );
      return response.Items ?? [];
    },

    /**
     * Lists only items that are still reachable through one of the user's
     * library views. A global `/Items?Recursive=true` query also returns
     * orphaned records that Jellyfin keeps after a library path is removed,
     * which made in-progress download files look like library items.
     */
    async listLibrary(userId: string): Promise<JellyfinItem[]> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
      }
      const views = await this.listUserViews(userId);
      const libraries = views.filter(
        (view): view is JellyfinItem & { Id: string } => typeof view.Id === "string" && view.Id.length > 0,
      );
      const itemsByView = await Promise.all(
        libraries.map(async (view) => {
          const query = new URLSearchParams(LIBRARY_QUERY);
          query.set("ParentId", view.Id);
          const response = await fetchJson<JellyfinItemsResponse>(
            "jellyfin",
            `${config.url}/Users/${encodeURIComponent(userId)}/Items?${query.toString()}`,
            { timeoutMs, headers: authHeaders() },
          );
          return response.Items ?? [];
        }),
      );
      const seen = new Set<string>();
      return itemsByView.flat().filter((item) => {
        const key = item.Id ?? `${item.Type ?? ""}:${item.Name ?? ""}`;
        if (seen.has(key)) {
          return false;
        }
        seen.add(key);
        return true;
      });
    },

    /**
     * Jellyfin's per-user resume list: partly watched movies and episodes,
     * newest first, already excluding finished items. `UserItems/Resume` is the
     * route Jellyfin 10.11 serves; the legacy `Users/{id}/Items/Resume` returns
     * the same body.
     */
    async listResumeItems(userId: string, limit: number): Promise<JellyfinItem[]> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
      }
      const query = new URLSearchParams({
        userId,
        Limit: String(limit),
        MediaTypes: "Video",
        SortBy: "DatePlayed",
        SortOrder: "Descending",
        Fields: RESUME_FIELDS,
        ImageTypeLimit: "1",
        EnableImageTypes: "Primary,Backdrop",
      });
      const response = await fetchJson<JellyfinItemsResponse>(
        "jellyfin",
        `${config.url}/UserItems/Resume?${query.toString()}`,
        { timeoutMs, headers: authHeaders() },
      );
      return response.Items ?? [];
    },

    /**
     * Jellyfin's Next Up list: one episode per series, the first unplayed one
     * after the highest played episode, with gaps in a season skipped and
     * specials left out. This is how a finished show still offers its next
     * episode. `EnableResumable` stays at its default (`true`) so a next-up
     * episode that already has a saved position is still listed — the caller
     * prefers the resume card for those.
     */
    async listNextUpItems(userId: string, limit: number): Promise<JellyfinItem[]> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
      }
      const query = new URLSearchParams({
        userId,
        Limit: String(limit),
        StartIndex: "0",
        Fields: RESUME_FIELDS,
        ImageTypeLimit: "1",
        EnableImageTypes: "Primary,Backdrop",
      });
      const response = await fetchJson<JellyfinItemsResponse>(
        "jellyfin",
        `${config.url}/Shows/NextUp?${query.toString()}`,
        { timeoutMs, headers: authHeaders() },
      );
      return response.Items ?? [];
    },

    /**
     * Episodes the user has finished, newest first. Used only as the gate for
     * next-up cards: Jellyfin's own `GetNextUpSeriesKeys` needs a series to have
     * *some* watch history, and when nothing is marked played it falls back to
     * the series' very first episode. Requiring a completed episode keeps
     * Continue watching to shows the user is actually watching.
     */
    async listPlayedEpisodes(userId: string, limit: number): Promise<JellyfinItem[]> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
      }
      const query = new URLSearchParams({
        userId,
        Recursive: "true",
        IncludeItemTypes: "Episode",
        Filters: "IsPlayed",
        SortBy: "DatePlayed",
        SortOrder: "Descending",
        Fields: "SeriesId,UserData",
        Limit: String(limit),
      });
      const response = await fetchJson<JellyfinItemsResponse>(
        "jellyfin",
        `${config.url}/Items?${query.toString()}`,
        { timeoutMs, headers: authHeaders() },
      );
      return response.Items ?? [];
    },

    async getItem(itemId: string, userId?: string): Promise<JellyfinItem> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
      }
      const query = new URLSearchParams({ Fields: DETAIL_FIELDS });
      if (userId) {
        query.set("userId", userId);
      }
      return fetchJson<JellyfinItem>(
        "jellyfin",
        `${config.url}/Items/${encodeURIComponent(itemId)}?${query.toString()}`,
        { timeoutMs, headers: authHeaders() },
      );
    },

    async getPlaybackInfo(itemId: string, userId: string): Promise<PlaybackInfoResponse> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
      }
      const query = new URLSearchParams({ userId });
      return fetchJson<PlaybackInfoResponse>(
        "jellyfin",
        `${config.url}/Items/${encodeURIComponent(itemId)}/PlaybackInfo?${query.toString()}`,
        { timeoutMs, headers: authHeaders() },
      );
    },

    async reportPlaybackStart(body: PlaybackStartInfo): Promise<void> {
      await postNoContent(`${config.url}/Sessions/Playing`, body);
    },

    async reportPlaybackProgress(body: PlaybackProgressInfo): Promise<void> {
      await postNoContent(`${config.url}/Sessions/Playing/Progress`, body);
    },

    async reportPlaybackStopped(body: PlaybackStopInfo): Promise<void> {
      await postNoContent(`${config.url}/Sessions/Playing/Stopped`, body);
    },

    async getSeasons(seriesId: string): Promise<JellyfinItem[]> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
      }
      const query = new URLSearchParams({
        Fields: "ProviderIds",
        ImageTypeLimit: "1",
        EnableImageTypes: "Primary",
      });
      const response = await fetchJson<JellyfinItemsResponse>(
        "jellyfin",
        `${config.url}/Shows/${encodeURIComponent(seriesId)}/Seasons?${query.toString()}`,
        { timeoutMs, headers: authHeaders() },
      );
      return response.Items ?? [];
    },

    /**
     * Jellyfin only fills `UserData` (played flag, playback position, played
     * percentage) when the request names a user, so anything that shows watch
     * state passes `userId`. Background scans and metadata warmers stay
     * user-agnostic by omitting it.
     */
    async getEpisodes(seriesId: string, userId?: string): Promise<JellyfinItem[]> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
      }
      const query = new URLSearchParams({
        Fields: "Overview,ProviderIds,Path",
        ImageTypeLimit: "1",
        EnableImageTypes: "Primary",
      });
      if (userId) {
        query.set("userId", userId);
      }
      const response = await fetchJson<JellyfinItemsResponse>(
        "jellyfin",
        `${config.url}/Shows/${encodeURIComponent(seriesId)}/Episodes?${query.toString()}`,
        { timeoutMs, headers: authHeaders() },
      );
      return response.Items ?? [];
    },

    /**
     * Every Movie or Series with its provider ids and path. Jellyfin's
     * `AnyProviderIdEquals` filter is unreliable (it also returns unrelated
     * items), so churn matches provider ids itself.
     */
    async listItemsByType(type: "Movie" | "Series"): Promise<JellyfinItem[]> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
      }
      const query = new URLSearchParams({
        Recursive: "true",
        IncludeItemTypes: type,
        Fields: "ProviderIds,Path",
        ImageTypeLimit: "0",
        Limit: "5000",
      });
      const response = await fetchJson<JellyfinItemsResponse>(
        "jellyfin",
        `${config.url}/Items?${query.toString()}`,
        { timeoutMs, headers: authHeaders() },
      );
      return response.Items ?? [];
    },

    /**
     * Every movie, series and episode with its provider ids and added date, so
     * a title's newest file can be dated without one request per series.
     */
    async listMediaDates(): Promise<JellyfinItem[]> {
      return listAllItems({
        IncludeItemTypes: "Movie,Series,Episode",
        Fields: "ProviderIds,DateCreated",
        EnableUserData: "false",
      });
    },

    /**
     * Movies and episodes the user has finished or started. Jellyfin combines
     * filters with AND, so the two states need a request each. Neither has a
     * limit: callers look for the oldest watch, which a newest-first window
     * would cut off.
     */
    async listWatchedItems(userId: string): Promise<JellyfinItem[]> {
      const lists = await Promise.all(
        ["IsPlayed", "IsResumable"].map((filter) =>
          listAllItems({
            userId,
            IncludeItemTypes: "Movie,Episode",
            Filters: filter,
            EnableUserData: "true",
          }),
        ),
      );
      return lists.flat();
    },

    async refreshLibrary(): Promise<void> {
      await postNoContent(`${config.url}/Library/Refresh`, {});
    },

    /** Delete a movie/series from the Jellyfin library and its filesystem. */
    async deleteItem(itemId: string): Promise<void> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
      }
      const response = await fetchWithTimeout(
        "jellyfin",
        `${config.url}/Items/${encodeURIComponent(itemId)}`,
        { method: "DELETE", headers: authHeaders() },
        timeoutMs,
      );
      if (!response.ok) {
        throw await upstreamResponseError("jellyfin", response);
      }
    },

    /**
     * Open a media URL without the request timeout: a movie can stream for
     * hours, so the caller aborts it when the browser goes away instead.
     */
    async openStream(
      url: string,
      init: { headers?: Record<string, string>; signal?: AbortSignal } = {},
    ): Promise<Response> {
      try {
        return await fetch(url, {
          method: "GET",
          signal: init.signal,
          headers: { ...authHeaders(), ...init.headers },
        });
      } catch (error) {
        if (init.signal?.aborted) {
          throw error;
        }
        throw new UpstreamError("jellyfin", "unreachable", "Jellyfin is unreachable");
      }
    },

    /** One subtitle track as WebVTT; Jellyfin converts embedded formats. */
    async getSubtitle(
      itemId: string,
      mediaSourceId: string,
      index: number,
    ): Promise<string | null> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
      }
      const url =
        `${config.url}/Videos/${encodeURIComponent(itemId)}` +
        `/${encodeURIComponent(mediaSourceId)}` +
        `/Subtitles/${encodeURIComponent(String(index))}/Stream.vtt`;
      const response = await fetchWithTimeout(
        "jellyfin",
        url,
        { headers: { ...authHeaders(), accept: "text/vtt" } },
        timeoutMs,
      );
      if (response.status === 404) {
        return null;
      }
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new UpstreamError(
            "jellyfin",
            "unauthorized",
            "Jellyfin rejected the API key",
            response.status,
          );
        }
        throw new UpstreamError(
          "jellyfin",
          "http",
          `Jellyfin returned HTTP ${response.status}`,
          response.status,
        );
      }
      return await response.text();
    },

    async getItemImage(itemId: string, query: JellyfinImageQuery): Promise<JellyfinImage | null> {
      if (!token) {
        throw new UpstreamError("jellyfin", "unauthorized", "Jellyfin API key is not configured");
      }
      const params = new URLSearchParams();
      if (query.tag) params.set("tag", query.tag);
      if (query.maxWidth !== undefined) params.set("maxWidth", String(query.maxWidth));
      if (query.maxHeight !== undefined) params.set("maxHeight", String(query.maxHeight));
      const suffix = params.size > 0 ? `?${params.toString()}` : "";
      // A backdrop image is always the first one; Jellyfin rejects
      // `Images/Backdrop` without an index.
      const imageType = query.type === "Backdrop" ? "Backdrop/0" : "Primary";
      const url = `${config.url}/Items/${encodeURIComponent(itemId)}/Images/${imageType}${suffix}`;

      const response = await fetchWithTimeout(
        "jellyfin",
        url,
        { headers: { ...authHeaders(), accept: "image/*" } },
        timeoutMs,
      );
      if (response.status === 404) {
        return null;
      }
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new UpstreamError(
            "jellyfin",
            "unauthorized",
            "Jellyfin rejected the API key",
            response.status,
          );
        }
        throw new UpstreamError(
          "jellyfin",
          "http",
          `Jellyfin returned HTTP ${response.status}`,
          response.status,
        );
      }

      return {
        body: Buffer.from(await response.arrayBuffer()),
        contentType: response.headers.get("content-type") ?? "image/jpeg",
      };
    },
  };
}

export type JellyfinClient = ReturnType<typeof createJellyfinClient>;

export function mapJellyfinItem(item: JellyfinItem): LibraryItem | null {
  if (!item.Id || !item.Name || (item.Type !== "Movie" && item.Type !== "Series")) {
    return null;
  }
  const tag = item.ImageTags?.Primary;
  return {
    id: item.Id,
    name: item.Name,
    type: item.Type,
    year: item.ProductionYear,
    overview: item.Overview,
    rating: item.CommunityRating,
    officialRating: item.OfficialRating,
    genres: item.Genres,
    runtimeMinutes:
      item.RunTimeTicks === undefined ? undefined : Math.round(item.RunTimeTicks / 600_000_000),
    imageUrl: tag
      ? `/api/library/images/${encodeURIComponent(item.Id)}?tag=${encodeURIComponent(tag)}`
      : undefined,
    tmdbId: providerNumber(item, "tmdb"),
    tvdbId: providerNumber(item, "tvdb"),
    imdbId: providerString(item, "imdb"),
    addedAt: latestAddedAt(item.DateCreated, item.DateLastMediaAdded),
  };
}

function providerNumber(item: JellyfinItem, key: string): number | undefined {
  const value = providerString(item, key);
  if (value === undefined) {
    return undefined;
  }
  const number = Number.parseInt(value, 10);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

/** Provider id lookup shared with the library scan's resolution check. */
export function providerString(item: JellyfinItem, key: string): string | undefined {
  const entry = Object.entries(item.ProviderIds ?? {}).find(
    ([providerKey]) => providerKey.toLowerCase() === key.toLowerCase(),
  );
  return entry?.[1]?.trim() || undefined;
}
