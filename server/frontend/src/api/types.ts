// The API's types, under the names the dashboard uses. They come from
// server/openapi.json: run `npm run openapi` in server/ after changing a backend
// schema, and add an alias here instead of writing an API type by hand.
import type { components } from "./generated/openapi";

type Schemas = components["schemas"];

export type ProfileSummary = Schemas["ProfileSummary"];
export type ManagedProfile = Schemas["ManagedProfile"];
export type AuthSessionResponse = Schemas["Session"] | Schemas["SignedOut"];
export type LoginInput = Schemas["LoginRequest"];
export type LoginResponse = Schemas["Session"];
export type ProfileLoginInput = Schemas["ProfileLoginRequest"];
export type ProfileLoginResponse = Schemas["Session"] | Schemas["PasswordSetupRequired"];
export type PasswordChangeInput = Schemas["ChangePasswordRequest"];
export type PasskeyEnrollInput = Schemas["PasskeyRegistrationRequest"];

export type ServiceStatus = Schemas["ServiceStatus"];
export type StatusResponse = Schemas["StatusResponse"];
export type StatsDiskUsage = Schemas["StatsDiskUsage"];
export type StatsTopItem = Schemas["StatsTopItem"];
export type VpnCheck = Schemas["VpnCheck"];
export type VpnStatusResponse = Schemas["VpnStatusResponse"];
export type ServiceState = ServiceStatus["state"];

export type MediaAddedBy = Schemas["MediaAddedBy"];
export type LibraryItem = Schemas["LibraryItem"];
export type LibraryResponse = Schemas["LibraryResponse"];
export type ContinueWatchingItem = Schemas["ContinueWatchingItem"];
export type RequestedLibraryItem = Schemas["RequestedLibraryItem"];
export type RequestedLibraryServiceState = Schemas["RequestedLibraryServiceState"];

export type SearchResult = Schemas["SearchResult"];
export type SearchServiceState = Schemas["SearchServiceState"];
export type SearchResponse = Schemas["SearchResponse"];
export type DiscoverResult = Schemas["DiscoverResult"];
export type DiscoverResponse = Schemas["DiscoverResponse"];
export type ArrRequestOptions = Schemas["ArrRequestOptions"];
export type RequestOptionsResponse = Schemas["RequestOptionsResponse"];
export type CreateRequestInput = Schemas["CreateMovieRequest"] | Schemas["CreateSeriesRequest"];

export type ActivityItem = Schemas["ActivityItem"];
export type ActivityServiceState = Schemas["ActivityServiceState"];
export type ReleaseRepickEvent = Schemas["ReleaseRepickEvent"];
export type BlockedDownloadEvent = Schemas["BlockedDownloadEvent"];
export type ActivityStatus = ActivityItem["status"];

export type ShowDownload = Schemas["ShowDownload"];
export type ShowEpisode = Schemas["ShowEpisode"];
export type ShowSeason = Schemas["ShowSeason"];
export type ShowDetailResponse = Schemas["ShowDetailResponse"];
export type ShowSource = ShowDetailResponse["source"];

export type ShowRelease = Schemas["ShowRelease"];
export type ReleaseGroup = Schemas["ReleaseGroup"];
export type ReleaseIndexerProgress = Schemas["ReleaseIndexerProgress"];
export type ReleaseSearchProgress = Schemas["ReleaseSearchProgress"];
export type CachedReleasesResponse = Schemas["CachedReleasesResponse"];
export type GrabMovieReleaseInput = Schemas["GrabMovieReleaseRequest"];
export type GrabShowReleaseInput = Schemas["GrabShowReleaseRequest"];

export type PlaybackItem = Schemas["PlaybackItem"];
export type PlaybackAudioTrack = Schemas["PlaybackAudioTrack"];
export type PlaybackSubtitle = Schemas["PlaybackSubtitle"];
export type PlaybackNextEpisode = Schemas["PlaybackNextEpisode"];
export type PlaybackQualityOption = Schemas["PlaybackQualityOption"];
export type PlaybackReport = Schemas["PlaybackReport"];
export type PlaybackQuality = PlaybackItem["quality"];
export type PlaybackSegment = Schemas["IntroDbSegment"];

export type ManagedIndexer = Schemas["ManagedIndexer"];
export type CatalogIndexer = Schemas["CatalogIndexer"];
export type IndexerContentType = CatalogIndexer["contentTypes"][number];
export type AddIndexerInput = Schemas["AddIndexerRequest"];

export type DiskShareSummary = Schemas["DiskShareSummary"];
export type DiskShareUserShare = Schemas["DiskShareUserShare"];
export type DeleteSuggestion = Schemas["DeleteSuggestion"];
export type DeleteSuggestionsResponse = Schemas["DeleteSuggestionsResponse"];

/** Sonarr's monitoring choices; not part of churn's API. */
export type RequestMonitor = "all" | "firstSeason" | "future" | "none";

export type PairedDevice = Schemas["PairedDevice"];
