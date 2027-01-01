import Foundation

// Getting a movie the household doesn't have: one press on the TV does what
// the web's Download button does. Churn adds the movie to Radarr without
// searching (POST /api/requests), searches its indexers itself, and starts a
// download only when someone picks a release. The TV picks the one that will
// look best and play directly on an Apple TV (AppleTVPick).

/// Churn's release search for one movie, from `/api/library/movies/:id/releases`.
public struct ReleaseList: Decodable, Sendable, Equatable {
    public enum State: String, Decodable, Sendable { case ready, searching, error }
    public struct Release: Decodable, Sendable, Equatable {
        /// Opaque, for grabbing it.
        public let id: String
        public let title: String
        public let canGrab: Bool
        public let seeders: Int?
        public let sizeBytes: Double?
        public let protocolName: String?
        /// True when the release is a season pack (full-season or multi-season).
        public let seasonPack: Bool?
        /// Individual episode numbers parsed from the listing. A season pack can have zero.
        public let mappedEpisodeCount: Int?
        /// A show's release that spans several seasons.
        public let multiSeason: Bool?
        /// A show's release: which season's search found it, for grabbing it.
        public let searchSeasonNumber: Int?

        private enum CodingKeys: String, CodingKey {
            case id, title, canGrab, seeders, sizeBytes, protocolName = "protocol"
            case seasonPack, mappedEpisodeCount, multiSeason, searchSeasonNumber
        }
    }
    public struct Group: Decodable, Sendable, Equatable {
        /// 0 = SD, 1 = 720p, 2 = 1080p, 3 = 2160p, 99 = unknown.
        public let tier: Int
        public let label: String
        /// Best first, as Churn ranks them.
        public let releases: [Release]
    }
    // Read with each release list so a change on another device applies to
    // the next request. Older servers and unknown values use Automatic.
    private let downloadQuality: String?
    public var householdQuality: DownloadQuality {
        downloadQuality.flatMap(DownloadQuality.init(rawValue:)) ?? .automatic
    }

    public let state: State
    public let detail: String?
    /// When the search finished (or started, while it runs). ISO 8601.
    public let fetchedAt: String?
    public let groups: [Group]

    /// The best release for an Apple TV (`AppleTVPick`), or nil if Churn can send none.
    /// - Parameter screen4K: the TV shows 4K, so 2160p is worth its size.
    public func best(screen4K: Bool = true, quality: DownloadQuality? = nil) -> Release? {
        AppleTVPick.choose(from: groups, screen4K: (quality ?? householdQuality).prefers4K(screen4K: screen4K))
    }

    /// How long ago the search finished, if it has.
    func age(now: Date) -> TimeInterval? {
        guard state != .searching, let fetchedAt,
              let date = try? Date(fetchedAt, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true))
                ?? Date(fetchedAt, strategy: .iso8601) else { return nil }
        return now.timeIntervalSince(date)
    }
}

/// Where getting a movie has got to, for the card that started it.
public enum FetchStep: Sendable, Equatable {
    /// Adding it to Churn.
    case requesting
    /// Churn is searching its indexers.
    case finding
    /// Sending the chosen release to the download client.
    case starting
}

/// How it ended.
public enum FetchOutcome: Sendable, Equatable {
    /// A download started; it now shows in `/api/activity`.
    case started(movieId: Int)
    /// Churn searched and found nothing it can download. `detail` is Churn's reason, if it gave one.
    case noCopy(movieId: Int?, detail: String?)
}

public extension ChurnClient {
    func movieReleases(movieId: Int) async throws -> ReleaseList {
        try await send(request(url("library/movies/\(movieId)/releases")))
    }

    /// Searches again; the answer is `searching` until it finishes.
    func refreshMovieReleases(movieId: Int) async throws -> ReleaseList {
        try await send(request(url("library/movies/\(movieId)/releases/refresh"), method: "POST"))
    }

    func grabMovieRelease(movieId: Int, releaseId: String) async throws {
        struct Body: Encodable { let releaseId: String }
        let req = try request(url("library/movies/\(movieId)/releases/grab"), method: "POST", body: Body(releaseId: releaseId))
        let (data, response) = try await transport.send(req)
        try Self.check(response, data)
    }
}

/// Requests a movie, waits for Churn's search, and starts the best release.
/// Asking again for a movie Churn already has (requested earlier, never
/// downloaded) works the same way.
public struct MovieFetcher: Sendable {
    let client: ChurnClient
    let sleep: @Sendable (Duration) async throws -> Void
    let now: @Sendable () -> Date
    /// How long to wait for Churn's search before giving up.
    let patience: Duration
    /// A finished search older than this is run again before giving up.
    let staleAfter: TimeInterval
    /// The TV shows 4K.
    let screen4K: Bool

    public init(client: ChurnClient,
                screen4K: Bool = true,
                patience: Duration = .seconds(120),
                staleAfter: TimeInterval = 6 * 3600,
                sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.client = client
        self.screen4K = screen4K
        self.patience = patience
        self.staleAfter = staleAfter
        self.sleep = sleep
        self.now = now
    }

    public func fetch(_ movie: SearchResult, quality: DownloadQuality? = nil, step: @Sendable (FetchStep) async -> Void = { _ in }) async throws -> FetchOutcome {
        await step(.requesting)
        guard let movieId = try await client.requestTitle(movie).id else {
            return .noCopy(movieId: nil, detail: nil)
        }
        await step(.finding)
        var list = try await settle(client.movieReleases(movieId: movieId), movieId: movieId)
        if list.best(screen4K: screen4K, quality: quality) == nil, list.state != .searching, (list.age(now: now()) ?? 0) > staleAfter {
            // An old search, from when this was requested before: search again.
            list = try await settle(client.refreshMovieReleases(movieId: movieId), movieId: movieId)
        }
        guard let release = list.best(screen4K: screen4K, quality: quality) else {
            return .noCopy(movieId: movieId, detail: list.state == .searching ? nil : list.detail)
        }
        await step(.starting)
        try await client.grabMovieRelease(movieId: movieId, releaseId: release.id)
        return .started(movieId: movieId)
    }

    /// Polls while Churn is still searching, up to `patience`.
    private func settle(_ first: ReleaseList, movieId: Int) async throws -> ReleaseList {
        var list = first
        var waited: Duration = .zero
        let interval: Duration = .seconds(2)
        while list.state == .searching, waited < patience {
            try await sleep(interval)
            waited += interval
            list = try await client.movieReleases(movieId: movieId)
        }
        return list
    }
}
