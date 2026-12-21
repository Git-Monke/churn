import Foundation

// Response types for the parts of Churn's API the app uses. Field names and
// optionality follow `server/openapi.json` (API version 1). Unknown fields are
// ignored, so a newer server that adds fields still decodes.

/// Jellyfin positions and runtimes are in ticks of 100 nanoseconds.
public enum Ticks {
    public static let perSecond = 10_000_000.0
    public static func seconds(_ ticks: Int) -> Double { Double(ticks) / perSecond }
    public static func ticks(_ seconds: Double) -> Int { Int((seconds * perSecond).rounded()) }
}

public struct Meta: Decodable, Sendable, Hashable {
    public struct API: Decodable, Sendable, Hashable {
        public let versions: [Int]
        public let current: Int
    }
    public let api: API
    public let features: [String]
}

public struct AuthUser: Decodable, Sendable, Hashable {
    public let id: String
    public let name: String
    public let isAdmin: Bool
}

public struct SessionResponse: Decodable, Sendable {
    public let authenticated: Bool
    public let user: AuthUser?
}

public struct PairingStart: Decodable, Sendable, Hashable {
    public let code: String
    public let pollToken: String
    public let approvePath: String
    public let pollIntervalSeconds: Double
    public let expiresAt: String
    /// Churn's one-step page for signing this same device in with a passkey.
    /// Older Churns don't have it.
    public var signInPath: String? = nil
}

/// A device waiting to be signed in, which a signed-in app may approve.
public struct WaitingDevice: Decodable, Sendable, Hashable, Identifiable {
    public let code: String
    public let deviceName: String
    public let expiresAt: String
    public var id: String { code }

    public init(code: String, deviceName: String, expiresAt: String) {
        self.code = code
        self.deviceName = deviceName
        self.expiresAt = expiresAt
    }
}

struct WaitingDevicesResponse: Decodable {
    let pairings: [WaitingDevice]
}

public struct PairingStatus: Decodable, Sendable {
    public enum Status: String, Decodable, Sendable { case pending, approved, denied }
    public let status: Status
    public let token: String?
    public let user: AuthUser?
}

/// `ok`, or why the library could not be read.
public enum ServiceState: String, Decodable, Sendable {
    case ok, setupRequired = "setup_required", unconfigured, unauthorized, unreachable
}

public struct LibraryItem: Codable, Sendable, Hashable, Identifiable {
    public enum Kind: String, Codable, Sendable { case movie = "Movie", series = "Series" }
    public let id: String
    public let name: String
    public let type: Kind
    public let year: Int?
    public let overview: String?
    public let rating: Double?
    public let officialRating: String?
    public let runtimeMinutes: Int?
    public let imageUrl: String?
    /// What Radarr (movies) and Sonarr (shows) know it by, for matching Discover's titles.
    public let tmdbId: Int?
    public let tvdbId: Int?
}

public struct LibraryResponse: Decodable, Sendable {
    public let state: ServiceState
    public let detail: String?
    public let items: [LibraryItem]
}

public struct ContinueWatchingItem: Codable, Sendable, Hashable, Identifiable {
    public enum Kind: String, Codable, Sendable { case movie, episode }
    public let id: String
    public let kind: Kind
    public let title: String
    public let episodeTitle: String?
    public let seasonNumber: Int?
    public let episodeNumber: Int?
    public let seriesId: String?
    public let positionTicks: Int
    public let runtimeTicks: Int?
    public let playedPercentage: Double
    /// The next episode of a show in progress, rather than something half-watched.
    public let upNext: Bool?
    public let imageUrl: String?
}

extension ContinueWatchingItem {
    /// The kind of picture a wide card or Top Shelf shows for it: an
    /// episode's own still (Jellyfin episodes have no backdrop), a movie's
    /// backdrop. Cards prefer `imageUrl`, which Churn picks the same way and
    /// falls back from (to the show's picture, or a movie's poster).
    public var wideImageKind: ChurnClient.ImageKind { kind == .episode ? .primary : .backdrop }
}

public struct ContinueWatchingResponse: Decodable, Sendable {
    public let state: ServiceState
    public let items: [ContinueWatchingItem]
}

public struct MovieSummary: Decodable, Sendable, Hashable {
    public let title: String
    public let year: Int?
    public let overview: String?
    public let network: String?
    public let rating: Double?
    public let runtimeMinutes: Int?
    public let imageUrl: String?
}

public struct MovieDetail: Decodable, Sendable {
    public let movie: MovieSummary
    /// Set once the movie is in Jellyfin, so it can be played.
    public let jellyfinId: String?
}

public struct SeriesSummary: Decodable, Sendable, Hashable {
    public let title: String
    public let year: Int?
    public let overview: String?
    public let network: String?
    public let rating: Double?
    public let imageUrl: String?
}

public struct ShowSeason: Decodable, Sendable, Hashable, Identifiable {
    public let seasonNumber: Int
    public let name: String
    public let episodeCount: Int
    public let availableCount: Int
    /// Episodes downloading now. Missing from older Churn.
    public let downloadingCount: Int?
    public var id: Int { seasonNumber }
}

public struct ShowEpisode: Decodable, Sendable, Hashable, Identifiable {
    public enum Availability: String, Decodable, Sendable { case jellyfin, missing, upcoming }
    public let key: String
    public let seasonNumber: Int
    public let episodeNumber: Int
    public let title: String
    public let overview: String?
    public let runtimeMinutes: Int?
    public let availability: Availability
    public let jellyfinId: String?
    public let imageUrl: String?
    public let played: Bool?
    public let progressPercent: Double?
    /// First aired, as `YYYY-MM-DD` or a full ISO 8601 time. Missing for a show
    /// Sonarr doesn't have.
    public let airDate: String?
    /// Sonarr already has the file, but Jellyfin hasn't indexed it yet.
    public let imported: Bool?
    public let download: EpisodeDownload?
    public var id: String { key }
}

/// An episode's download, as `/api/library/shows/…` reports it.
public struct EpisodeDownload: Decodable, Sendable, Hashable {
    /// `queued`, `downloading`, `importing` or `warning`.
    public let status: String
    /// Churn reports a percentage from 0 to 100, like the activity feed.
    public let progress: Double
    public let timeLeft: String?
}

public struct ShowDetail: Decodable, Sendable {
    /// Sonarr's id for the show, when Sonarr has it: what getting episodes needs.
    public let sonarrId: Int?
    public let series: SeriesSummary
    /// Jellyfin is scanning a show that has no indexed episodes yet.
    public let scanning: Bool?
    public let defaultSeason: Int?
    public let seasons: [ShowSeason]
    public let episodes: [ShowEpisode]
}

public enum PlaybackQuality: String, Codable, Sendable, CaseIterable {
    case max, high, medium, low
}

/// One IntroDB range, in seconds from the start of the file.
public struct SegmentRange: Decodable, Sendable, Hashable {
    public let startSec: Double
    public let endSec: Double
    public init(startSec: Double, endSec: Double) {
        self.startSec = startSec
        self.endSec = endSec
    }
    public func contains(_ seconds: Double) -> Bool { seconds >= startSec && seconds < endSec }
}

public struct Segments: Decodable, Sendable, Hashable {
    public let intro: SegmentRange?
    public let recap: SegmentRange?
    public let outro: SegmentRange?
    public init(intro: SegmentRange? = nil, recap: SegmentRange? = nil, outro: SegmentRange? = nil) {
        self.intro = intro
        self.recap = recap
        self.outro = outro
    }
}

public struct PlaybackSubtitle: Decodable, Sendable, Hashable {
    public let index: Int
    public let title: String?
    public let language: String?
    public let url: String
}

public struct NextEpisode: Decodable, Sendable, Hashable {
    public let id: String
    public let name: String
    public let seasonNumber: Int
    public let episodeNumber: Int

    public init(id: String, name: String, seasonNumber: Int, episodeNumber: Int) {
        self.id = id
        self.name = name
        self.seasonNumber = seasonNumber
        self.episodeNumber = episodeNumber
    }
}

public struct PlaybackItem: Decodable, Sendable {
    public enum Method: String, Codable, Sendable { case direct, hls }
    public let id: String
    public let name: String
    public let type: String
    public let seriesName: String?
    public let seasonNumber: Int?
    public let episodeNumber: Int?
    public let overview: String?
    public let streamUrl: String
    public let playbackMethod: Method
    public let quality: PlaybackQuality
    public let positionTicks: Int?
    public let runtimeTicks: Int?
    public let playSessionId: String?
    public let mediaSourceId: String?
    public let segments: Segments?
    /// Chapter marks from the file, as Jellyfin read them; nil from older servers.
    public let chapters: [PlaybackChapter]?
    public let nextEpisode: NextEpisode?
    public let subtitles: [PlaybackSubtitle]
}

public struct PlaybackChapter: Decodable, Sendable, Hashable {
    public let startTicks: Int
    /// The chapter's own title; nil when the file leaves it blank.
    public let name: String?

    public init(startTicks: Int, name: String? = nil) {
        self.startTicks = startTicks
        self.name = name
    }
}

public struct PlaybackItemResponse: Decodable, Sendable {
    public let state: String
    public let detail: String?
    public let item: PlaybackItem?
}

/// Body of POST /api/v1/playback/items/:id/{start,progress,stop}.
public struct PlaybackReport: Encodable, Sendable, Equatable {
    public enum Kind: String, Sendable { case start, progress, stop }
    public let positionTicks: Int
    public let playSessionId: String?
    public let mediaSourceId: String?
    public let isPaused: Bool
    public let playbackMethod: String

    public init(positionTicks: Int, playSessionId: String?, mediaSourceId: String?,
                isPaused: Bool, playbackMethod: String) {
        self.positionTicks = positionTicks
        self.playSessionId = playSessionId
        self.mediaSourceId = mediaSourceId
        self.isPaused = isPaused
        self.playbackMethod = playbackMethod
    }
}

// MARK: Search

/// A title Sonarr or Radarr knows about, from `GET /api/v1/search`.
public struct SearchResult: Decodable, Sendable, Hashable, Identifiable {
    public enum Kind: String, Codable, Sendable { case movie, series }
    public let key: String
    public let kind: Kind
    public let title: String
    public let year: Int?
    public let overview: String?
    public let imageUrl: String?
    /// Sonarr or Radarr has it (requested); nil when that couldn't be checked.
    public let inLibrary: Bool?
    /// The movie file, or every episode, is downloaded.
    public let available: Bool?
    /// What Radarr (movies) or Sonarr (shows) needs to add it.
    public let tmdbId: Int?
    public let tvdbId: Int?
    public let genres: [String]?
    public var id: String { key }

    /// A title nobody has asked for yet, which Churn can add.
    public var canRequest: Bool {
        inLibrary == false && (kind == .movie ? tmdbId != nil : tvdbId != nil)
    }
}

/// What Churn did with a request: added it, or found it already there.
public struct RequestResult: Decodable, Sendable, Equatable {
    public enum Status: String, Decodable, Sendable { case added, alreadyExists = "already_exists" }
    public let status: Status
    public let title: String
    /// Radarr's or Sonarr's id for it, added or already there.
    public let id: Int?
}

public struct SearchResponse: Decodable, Sendable {
    public struct Service: Decodable, Sendable {
        public let id: String
        /// `ok` when the service answered; otherwise why not.
        public let state: String
        public let detail: String?
    }
    public let query: String
    public let results: [SearchResult]
    public let services: [Service]

    public init(query: String, results: [SearchResult], services: [Service]) {
        self.query = query
        self.results = results
        self.services = services
    }
}

/// What Search shows: titles in the library first, which play, then the rest.
public struct SearchMatches: Sendable, Equatable {
    public let inLibrary: [LibraryItem]
    public let elsewhere: [SearchResult]

    /// Library titles whose name contains the query, then Churn's results that
    /// aren't one of them (same title and year, ignoring case and accents).
    public init(query: String, library: [LibraryItem], results: [SearchResult]) {
        let needle = Self.fold(query)
        let mine = needle.isEmpty ? [] : library.filter { Self.fold($0.name).contains(needle) }
        let owned = Set(library.map { Self.identity($0.name, $0.year) })
        inLibrary = mine
        elsewhere = results.filter { !owned.contains(Self.identity($0.title, $0.year)) }
    }

    static func fold(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
            .trimmingCharacters(in: .whitespaces)
    }

    static func identity(_ title: String, _ year: Int?) -> String { "\(fold(title))|\(year ?? 0)" }
}

// MARK: People on this Apple TV

/// Someone who paired this Apple TV from their own phone, with their device token.
public struct PairedPerson: Codable, Sendable, Hashable, Identifiable {
    public let userId: String
    public var name: String
    public let token: String
    public var id: String { userId }

    public init(userId: String, name: String, token: String) {
        self.userId = userId
        self.name = name
        self.token = token
    }
}

/// Everyone paired on this Apple TV, all with the same Churn, and who is watching.
public struct Household: Codable, Sendable, Equatable {
    public let baseURL: URL
    public private(set) var people: [PairedPerson]
    public private(set) var currentId: String?

    public init(baseURL: URL, people: [PairedPerson] = [], currentId: String? = nil) {
        self.baseURL = baseURL
        self.people = people
        self.currentId = currentId
    }

    /// Who is watching: the chosen person, or the only one. Nil means ask.
    public var current: PairedPerson? {
        people.first { $0.id == currentId } ?? (people.count == 1 ? people.first : nil)
    }

    /// A new pairing. Pairing again as the same person replaces their old token.
    public mutating func add(_ person: PairedPerson) {
        people.removeAll { $0.userId == person.userId }
        people.append(person)
        currentId = person.userId
    }

    public mutating func choose(_ id: String) {
        guard people.contains(where: { $0.id == id }) else { return }
        currentId = id
    }

    /// Unpaired (here or from the web). Nobody is chosen afterwards unless one person is left.
    public mutating func remove(_ id: String) {
        people.removeAll { $0.id == id }
        if currentId == id { currentId = nil }
    }

    /// Fills in who a token belongs to, for a pairing saved before names were kept.
    public mutating func identify(token: String, as user: AuthUser) {
        guard let index = people.firstIndex(where: { $0.token == token }) else { return }
        let wasCurrent = currentId == people[index].userId
        people[index] = PairedPerson(userId: user.id, name: user.name, token: token)
        // An older pairing of the same person goes.
        people.removeAll { $0.userId == user.id && $0.token != token }
        if wasCurrent { currentId = user.id }
    }
}

/// Who's watching, remembered for each Apple TV user rather than in the
/// household's shared Keychain item.
///
/// tvOS says whether a choice may be kept (`TVUserManager`): when the person
/// at the TV has their own Apple TV user, their app preferences are theirs, so
/// the choice is saved there and the picker is skipped next time. On a shared
/// default user it is not saved, and the picker asks at each launch.
public struct WatchingMemory {
    public static let key = "watchingPersonId"
    let defaults: UserDefaults
    let remembers: Bool

    public init(defaults: UserDefaults, remembers: Bool) {
        self.defaults = defaults
        self.remembers = remembers
    }

    /// The household as loaded, with this Apple TV user's choice, if any.
    /// A choice kept in the household itself (before choices moved here) counts.
    public func restore(_ household: Household) -> Household {
        let id = remembers ? defaults.string(forKey: Self.key) ?? household.currentId : nil
        var restored = Household(baseURL: household.baseURL, people: household.people)
        if let id { restored.choose(id) }
        return restored
    }

    /// Keeps the choice for this Apple TV user, and returns what is shared:
    /// the household without anyone's choice.
    public func remember(_ household: Household) -> Household {
        if remembers, let id = household.current?.id, household.people.count > 1 {
            defaults.set(id, forKey: Self.key)
        } else {
            defaults.removeObject(forKey: Self.key)
        }
        return Household(baseURL: household.baseURL, people: household.people)
    }

    public func forget() { defaults.removeObject(forKey: Self.key) }
}
