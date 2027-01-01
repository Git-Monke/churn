import Foundation

// Getting a show by season or episode, as the iTunes Store sells them. Churn
// adds a requested show to Sonarr with nothing monitored, so nothing downloads
// until someone picks: a whole season (one download holding every episode,
// when there is a good one) or single episodes. Churn searches each season as
// soon as the show is added; one episode's downloads are that season search,
// narrowed. The pick is the movies' one (AppleTVPick).

public extension ChurnClient {
    /// A show by Sonarr's id: every season and episode, downloaded or not.
    func show(sonarrId: Int) async throws -> ShowDetail {
        try await send(request(url("library/shows/sonarr/\(sonarrId)")))
    }

    /// The downloads Churn found for a season, or for one of its episodes.
    func showReleases(sonarrId: Int, season: Int, episode: Int? = nil) async throws -> ReleaseList {
        try await send(request(url("library/shows/sonarr/\(sonarrId)/releases", query: Self.seasonQuery(season, episode))))
    }

    /// Searches the season again; the answer is `searching` until it finishes.
    func refreshShowReleases(sonarrId: Int, season: Int, episode: Int? = nil) async throws -> ReleaseList {
        try await send(request(url("library/shows/sonarr/\(sonarrId)/releases/refresh", query: Self.seasonQuery(season, episode)),
                               method: "POST"))
    }

    /// Starts one of a season's or episode's downloads.
    func grabShowRelease(sonarrId: Int, season: Int, episode: Int? = nil, release: ReleaseList.Release) async throws {
        struct Body: Encodable {
            let seasonNumber: Int
            let episodeNumber: Int?
            let searchSeasonNumber: Int?
            let releaseId: String
        }
        let body = Body(seasonNumber: season, episodeNumber: episode,
                        searchSeasonNumber: release.searchSeasonNumber, releaseId: release.id)
        let req = try request(url("library/shows/sonarr/\(sonarrId)/releases/grab"), method: "POST", body: body)
        let (data, response) = try await transport.send(req)
        try Self.check(response, data)
    }

    /// Stops an episode's download.
    func cancelEpisodeDownload(sonarrId: Int, season: Int, episode: Int) async throws {
        let req = try request(url("library/shows/sonarr/\(sonarrId)/episodes/\(season)/\(episode)/download"), method: "DELETE")
        let (data, response) = try await transport.send(req)
        try Self.check(response, data)
    }

    private static func seasonQuery(_ season: Int, _ episode: Int?) -> [URLQueryItem] {
        [URLQueryItem(name: "season", value: String(season))]
            + (episode.map { [URLQueryItem(name: "episode", value: String($0))] } ?? [])
    }
}

public extension ShowEpisode {
    /// On its way: Churn reports a download for it.
    var downloading: Bool { download != nil }

    /// Aired, so there can be a download of it.
    func aired(on now: Date) -> Bool {
        guard availability != .upcoming else { return false }
        guard let airDate, let date = Self.date(airDate) else { return true }
        return date <= now
    }

    /// Worth getting: aired, and neither downloaded nor on its way.
    func gettable(now: Date) -> Bool {
        availability == .missing && imported != true && !downloading && aired(on: now)
    }

    private static func date(_ value: String) -> Date? {
        (try? Date(value, strategy: .iso8601.year().month().day()))
            ?? (try? Date(value, strategy: .iso8601))
            ?? (try? Date(value, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true)))
    }
}

public extension ReleaseList {
    /// The best download holding every one of `episodeCount` episodes of one
    /// season, for an Apple TV.
    func bestWholeSeason(season: Int, episodeCount: Int, screen4K: Bool = true, quality: DownloadQuality? = nil) -> Release? {
        best(screen4K: screen4K, quality: quality) { release in
            guard episodeCount > 0, release.multiSeason != true,
                  let count = release.mappedEpisodeCount else { return false }
            if count != 0 { return count >= episodeCount }
            // A season pack can have no individual episode numbers. Require the
            // server's pack flag and its single-season match.
            return release.seasonPack == true && release.multiSeason == false
                && release.searchSeasonNumber == season
        }
    }

    /// The best download of a single episode, for an Apple TV. A download
    /// Churn couldn't match to episodes may be a whole season, so it's left out.
    func bestEpisode(screen4K: Bool = true, quality: DownloadQuality? = nil) -> Release? {
        best(screen4K: screen4K, quality: quality) { $0.mappedEpisodeCount == 1 && $0.multiSeason != true }
    }

    private func best(screen4K: Bool, quality: DownloadQuality?, where keep: (Release) -> Bool) -> Release? {
        let kept = groups.map { Group(tier: $0.tier, label: $0.label, releases: $0.releases.filter(keep)) }
        return AppleTVPick.choose(from: kept, screen4K: (quality ?? householdQuality).prefers4K(screen4K: screen4K))
    }
}

/// Why getting a season or episode stopped.
public enum ShowFetchError: Error, Equatable, LocalizedError {
    /// Churn's search was still going when the fetcher stopped waiting.
    case stillSearching

    public var errorDescription: String? {
        switch self {
        case .stillSearching:
            String(localized: "Churn is still searching for downloads. Try again in a few minutes.", bundle: .module)
        }
    }
}

/// Getting several seasons stopped partway: what it started before `error`.
public struct ShowFetchStopped: Error {
    public let outcome: ShowFetchOutcome
    public let error: any Error
}

/// Where getting a season or episode has got to.
public enum ShowFetchStep: Sendable, Equatable {
    /// Adding the show to Churn.
    case adding
    /// Waiting for Churn's search.
    case finding
    /// Starting downloads: `done` of `total` episodes so far (1 of 1 for a whole season).
    case starting(done: Int, total: Int)
}

/// What getting a season or episodes started.
public struct ShowFetchOutcome: Sendable, Equatable {
    /// One download holds the whole season.
    public var wholeSeason = false
    /// Episodes now downloading, by `ShowEpisode.key`.
    public var started: [String] = []
    /// Episodes Churn found no download for, by key.
    public var notFound: [String] = []

    public init(wholeSeason: Bool = false, started: [String] = [], notFound: [String] = []) {
        self.wholeSeason = wholeSeason
        self.started = started
        self.notFound = notFound
    }
}

/// Gets a show's seasons and episodes: the whole season in one download when
/// there's a good one, otherwise episode by episode.
public struct ShowFetcher: Sendable {
    let client: ChurnClient
    let sleep: @Sendable (Duration) async throws -> Void
    let now: @Sendable () -> Date
    /// How long to wait for Churn's search before giving up.
    let patience: Duration
    /// A finished search older than this is run again when it found nothing.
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

    /// Adds a show from search to Churn (nothing downloads) and returns
    /// Sonarr's id for it, to open its page.
    public func add(_ show: SearchResult) async throws -> Int? {
        try await client.requestTitle(show).id
    }

    /// Gets what's missing of a season: in one download when nothing of it is
    /// here yet and Churn found one holding every aired episode, otherwise
    /// each missing episode.
    public func season(_ number: Int, of detail: ShowDetail, sonarrId: Int, quality: DownloadQuality? = nil,
                       step: @Sendable (ShowFetchStep) async -> Void = { _ in }) async throws -> ShowFetchOutcome {
        let episodes = detail.episodes.filter { $0.seasonNumber == number }
        let aired = episodes.filter { $0.aired(on: now()) }
        let wanted = aired.filter { $0.gettable(now: now()) }
        guard !wanted.isEmpty else { return ShowFetchOutcome() }

        await step(.finding)
        // A whole season only when none of it is here or on its way, so
        // nothing downloads twice.
        if wanted.count == aired.count {
            let list = try await settled(sonarrId: sonarrId, season: number, episode: nil) {
                $0.bestWholeSeason(season: number, episodeCount: aired.count, screen4K: screen4K, quality: quality)
            }
            if let pack = list.bestWholeSeason(season: number, episodeCount: aired.count, screen4K: screen4K, quality: quality) {
                await step(.starting(done: 0, total: 1))
                try await client.grabShowRelease(sonarrId: sonarrId, season: number, release: pack)
                return ShowFetchOutcome(wholeSeason: true, started: wanted.map(\.key))
            }
        }

        var outcome = ShowFetchOutcome()
        for (index, episode) in wanted.enumerated() {
            await step(.starting(done: index, total: wanted.count))
            if try await startEpisode(episode, sonarrId: sonarrId, quality: quality) {
                outcome.started.append(episode.key)
            } else {
                outcome.notFound.append(episode.key)
            }
        }
        return outcome
    }

    /// Gets one episode.
    public func episode(_ episode: ShowEpisode, sonarrId: Int,
                        step: @Sendable (ShowFetchStep) async -> Void = { _ in }) async throws -> ShowFetchOutcome {
        guard episode.gettable(now: now()) else { return ShowFetchOutcome() }
        await step(.finding)
        return try await startEpisode(episode, sonarrId: sonarrId)
            ? ShowFetchOutcome(started: [episode.key])
            : ShowFetchOutcome(notFound: [episode.key])
    }

    /// Every season, oldest first, specials last. If one fails after others
    /// started, throws `ShowFetchStopped` with what did start.
    public func allSeasons(of detail: ShowDetail, sonarrId: Int,
                           step: @Sendable (Int, ShowFetchStep) async -> Void = { _, _ in }) async throws -> ShowFetchOutcome {
        var total = ShowFetchOutcome()
        for season in Self.seasonOrder(detail.seasons) {
            let outcome: ShowFetchOutcome
            do {
                outcome = try await self.season(season.seasonNumber, of: detail, sonarrId: sonarrId) { await step(season.seasonNumber, $0) }
            } catch {
                if total == ShowFetchOutcome() || error is CancellationError { throw error }
                throw ShowFetchStopped(outcome: total, error: error)
            }
            total.started += outcome.started
            total.notFound += outcome.notFound
        }
        return total
    }

    /// Seasons in order, with specials (season 0) last.
    public static func seasonOrder(_ seasons: [ShowSeason]) -> [ShowSeason] {
        seasons.filter { $0.seasonNumber > 0 }.sorted { $0.seasonNumber < $1.seasonNumber }
            + seasons.filter { $0.seasonNumber == 0 }
    }

    private func startEpisode(_ episode: ShowEpisode, sonarrId: Int, quality: DownloadQuality? = nil) async throws -> Bool {
        let list = try await settled(sonarrId: sonarrId, season: episode.seasonNumber, episode: episode.episodeNumber) {
            $0.bestEpisode(screen4K: screen4K, quality: quality)
        }
        guard let release = list.bestEpisode(screen4K: screen4K, quality: quality) else { return false }
        try await client.grabShowRelease(sonarrId: sonarrId, season: episode.seasonNumber,
                                         episode: episode.episodeNumber, release: release)
        return true
    }

    /// The downloads for a season or episode once Churn's search has finished,
    /// searching again if an old search found nothing usable. Throws
    /// `stillSearching` rather than wait past `patience`, so one slow search
    /// stops the rest instead of each waiting in turn.
    private func settled(sonarrId: Int, season: Int, episode: Int?,
                         usable: (ReleaseList) -> ReleaseList.Release?) async throws -> ReleaseList {
        var list = try await poll(client.showReleases(sonarrId: sonarrId, season: season, episode: episode),
                                  sonarrId: sonarrId, season: season, episode: episode)
        if usable(list) == nil, list.state != .searching, (list.age(now: now()) ?? 0) > staleAfter {
            list = try await poll(client.refreshShowReleases(sonarrId: sonarrId, season: season, episode: episode),
                                  sonarrId: sonarrId, season: season, episode: episode)
        }
        return list
    }

    private func poll(_ first: ReleaseList, sonarrId: Int, season: Int, episode: Int?) async throws -> ReleaseList {
        var list = first
        var waited: Duration = .zero
        let interval: Duration = .seconds(2)
        while list.state == .searching, waited < patience {
            try await sleep(interval)
            waited += interval
            list = try await client.showReleases(sonarrId: sonarrId, season: season, episode: episode)
        }
        if list.state == .searching { throw ShowFetchError.stillSearching }
        return list
    }
}
