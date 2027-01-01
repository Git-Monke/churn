import ChurnAPI
import Foundation
import Observation

/// Opens a show from search on its own page, which adds it to Churn.
struct ShowRoute: Hashable {
    let result: SearchResult
}

/// A show's page on any of the apps: its seasons and episodes, what each one
/// offers (Play, Get, progress) and getting them, as the iTunes Store sells
/// a show by the season or by the episode. One per page.
@MainActor @Observable
final class ShowGetting {
    /// What an episode's button does.
    enum EpisodeAction: Equatable {
        case play
        case get
        /// Being found or started.
        case working
        /// Downloading, 0 to 1.
        case downloading(Double)
        case importing
        case delayed
        /// Not aired yet; its air date when known.
        case upcoming(String?)
        /// Churn found no download of it.
        case notFound
    }

    /// What a season's button does.
    enum SeasonAction: Equatable {
        /// Get the season's `count` missing episodes; `bytes` once a single
        /// download holding them all is known.
        case get(count: Int, bytes: Double?)
        case working(ShowFetchStep)
        /// Nothing left to get: it's here, on its way or not aired.
        case none
    }

    enum Source: Equatable {
        case jellyfin(String)
        case sonarr(Int)
        /// A show from search: added to Churn (nothing downloads) when its page opens.
        case search(SearchResult)
    }

    let source: Source
    private let client: ChurnClient
    private let fetcher: ShowFetcher
    private let now: () -> Date
    /// Something started downloading: the app refreshes On Its Way.
    private let started: @MainActor () async -> Void

    private(set) var detail: ShowDetail?
    /// Sonarr's id for a show added from search.
    private var addedId: Int?
    private(set) var problem: String?
    /// What getting just did, to say once.
    private(set) var notice: String?
    private var seasonWork: [Int: ShowFetchStep] = [:]
    private var episodeWork: Set<String> = []
    private var allWork = false
    private var missingDownloads: Set<String> = []
    /// A season's single download, for this screen, and when it was looked up.
    private var wholeSeasonSizes: [Int: (bytes: Double, at: Date)] = [:]
    private let screen4K: Bool

    init(source: Source, client: ChurnClient, screen4K: Bool = true,
         fetcher: ShowFetcher? = nil,
         now: @escaping () -> Date = { Date() },
         started: @escaping @MainActor () async -> Void = {}) {
        self.source = source
        self.client = client
        self.screen4K = screen4K
        self.fetcher = fetcher ?? ShowFetcher(client: client, screen4K: screen4K)
        self.now = now
        self.started = started
    }

    /// Sonarr's id: getting episodes needs it.
    var sonarrId: Int? {
        if case let .sonarr(id) = source { return id }
        return addedId ?? detail?.sonarrId
    }

    /// Whether episodes can be got here (Churn knows the show in Sonarr).
    var canGet: Bool { sonarrId != nil }

    /// Seasons in order, specials last.
    var seasons: [ShowSeason] { ShowFetcher.seasonOrder(detail?.seasons ?? []) }

    /// The seasons worth listing: every one where episodes can be got,
    /// otherwise the ones with something to watch.
    var shownSeasons: [ShowSeason] {
        guard !canGet else { return seasons }
        let watchable = seasons.filter { $0.availableCount > 0 }
        return watchable.isEmpty ? seasons : watchable
    }

    /// The season to open on: `preferred` if listed, else Churn's pick, else the last.
    func startingSeason(preferring preferred: Int?) -> Int? {
        let shown = shownSeasons.map(\.seasonNumber)
        if let preferred, shown.contains(preferred) { return preferred }
        if let pick = detail?.defaultSeason, shown.contains(pick) { return pick }
        return shownSeasons.last(where: { $0.seasonNumber > 0 })?.seasonNumber ?? shown.last
    }

    func episodes(in season: Int) -> [ShowEpisode] {
        detail?.episodes.filter { $0.seasonNumber == season }.sorted { $0.episodeNumber < $1.episodeNumber } ?? []
    }

    /// Limit each library wait to 30 automatic checks (about five minutes).
    /// A stalled file must not prevent newer episodes from getting their own checks.
    private enum LibraryWait: Hashable {
        case scan
        case episode(String)
    }
    private static let pollLimit = 30
    private var polls: [LibraryWait: Int] = [:]

    private func trackLibraryWaits(_ detail: ShowDetail) {
        var next: [LibraryWait: Int] = [:]
        if detail.scanning == true { next[.scan] = polls[.scan] ?? 0 }
        for episode in detail.episodes {
            guard episode.download?.status == "importing"
                    || (episode.download == nil && !episode.playable && episode.imported == true) else { continue }
            let key = LibraryWait.episode(episode.key)
            next[key] = polls[key] ?? 0
        }
        polls = next
    }

    var scanning: Bool { polls[.scan].map { $0 < Self.pollLimit } ?? false }
    var libraryDelayed: Bool { polls.values.contains(Self.pollLimit) }

    func checkLibraryAgain() async {
        guard libraryDelayed else { return }
        polls = polls.mapValues { $0 == Self.pollLimit ? 0 : $0 }
        await load()
    }

    var busy: Bool {
        allWork || !seasonWork.isEmpty || !episodeWork.isEmpty
            || polls.values.contains { $0 < Self.pollLimit }
            || detail?.episodes.contains { $0.downloading && $0.download?.status != "importing" } == true
    }

    func load() async {
        do {
            let detail: ShowDetail
            switch source {
            case let .jellyfin(id): detail = try await client.show(jellyfinId: id)
            case let .sonarr(id): detail = try await client.show(sonarrId: id)
            case let .search(result):
                if addedId == nil { addedId = try await fetcher.add(result) }
                guard let addedId else {
                    problem = String(localized: "Churn couldn't add this show.")
                    return
                }
                detail = try await client.show(sonarrId: addedId)
            }
            guard !Task.isCancelled else { return }
            trackLibraryWaits(detail)
            self.detail = detail
            problem = nil
        } catch {
            guard !Task.isCancelled, !(error is CancellationError) else { return }
            if detail == nil { problem = error.localizedDescription }
        }
    }

    /// Keeps the page current while something is on its way: every
    /// `interval`, for as long as the page is open.
    func watch(every interval: Duration = .seconds(10)) async {
        while !Task.isCancelled {
            do { try await Task.sleep(for: interval) } catch { return }
            await pollIfNeeded()
        }
    }

    func pollIfNeeded() async {
        guard busy, !Task.isCancelled else { return }
        let waiting = polls.keys
        await load()
        guard !Task.isCancelled else { return }
        // Count failed refreshes too. A new wait discovered by load starts at zero.
        for key in waiting {
            if let count = polls[key], count < Self.pollLimit { polls[key] = count + 1 }
        }
    }

    func action(for episode: ShowEpisode) -> EpisodeAction {
        if episodeWork.contains(episode.key) || (seasonWork[episode.seasonNumber] != nil && episode.gettable(now: now())) {
            return .working
        }
        if polls[.episode(episode.key)] == Self.pollLimit { return .delayed }
        if let download = episode.download {
            if download.status == "importing" { return .importing }
            // Churn 0.3.1, 0.3.3 and 0.4.1 all round the torrent fraction
            // to a percentage on the server. A wire value of 1 means 1%.
            return .downloading(min(max(download.progress / 100, 0), 1))
        }
        if episode.playable { return .play }
        if episode.imported == true { return .importing }
        if !episode.aired(on: now()) { return .upcoming(episode.airDate) }
        if missingDownloads.contains(episode.key) { return .notFound }
        return canGet && episode.availability == .missing ? .get : .notFound
    }

    func action(for season: Int) -> SeasonAction {
        if let step = seasonWork[season] { return .working(step) }
        let wanted = episodes(in: season).filter { $0.gettable(now: now()) && !missingDownloads.contains($0.key) }
        guard canGet, !wanted.isEmpty else { return .none }
        // The single download's size counts only while the whole season would be got in it.
        let aired = episodes(in: season).filter { $0.aired(on: now()) }.count
        return .get(count: wanted.count, bytes: wanted.count == aired ? wholeSeasonSizes[season]?.bytes : nil)
    }

    /// How much getting every season would download, when known for each
    /// (nil otherwise), and how many episodes.
    var allSeasonsOffer: (episodes: Int, bytes: Double?) {
        var count = 0
        var bytes: Double? = 0
        for season in seasons {
            guard case let .get(missing, size) = action(for: season.seasonNumber) else { continue }
            count += missing
            bytes = size.flatMap { s in bytes.map { $0 + s } }
        }
        return (count, bytes)
    }

    /// Learns the size of a season's single download, for its button. Quiet
    /// if Churn hasn't searched yet: the button just has no size. A size is
    /// looked up again after a few minutes, as Churn's search may have changed.
    func prepare(season: Int) async {
        guard let sonarrId else { return }
        if let known = wholeSeasonSizes[season], now().timeIntervalSince(known.at) < 300 { return }
        let all = episodes(in: season).filter { $0.aired(on: now()) }
        guard !all.isEmpty, all.allSatisfy({ $0.gettable(now: now()) }),
              let list = try? await client.showReleases(sonarrId: sonarrId, season: season),
              list.state != .searching else { return }
        wholeSeasonSizes[season] = list.bestWholeSeason(season: season, episodeCount: all.count, screen4K: screen4K)?.sizeBytes
            .map { ($0, now()) }
    }

    func getSeason(_ season: Int) async {
        guard let sonarrId, let detail, seasonWork[season] == nil else { return }
        seasonWork[season] = .finding
        defer { seasonWork[season] = nil }
        do {
            let outcome = try await fetcher.season(season, of: detail, sonarrId: sonarrId) { step in
                await MainActor.run { self.seasonWork[season] = step }
            }
            record(outcome)
        } catch {
            notice = error.localizedDescription
        }
        await finish()
    }

    func getEpisode(_ episode: ShowEpisode) async {
        guard let sonarrId, !episodeWork.contains(episode.key) else { return }
        episodeWork.insert(episode.key)
        defer { episodeWork.remove(episode.key) }
        do {
            record(try await fetcher.episode(episode, sonarrId: sonarrId))
        } catch {
            notice = error.localizedDescription
        }
        await finish()
    }

    func getAllSeasons() async {
        guard let sonarrId, let detail, !allWork else { return }
        allWork = true
        defer {
            allWork = false
            seasonWork = [:]
        }
        do {
            let outcome = try await fetcher.allSeasons(of: detail, sonarrId: sonarrId) { season, step in
                // One season at a time: earlier ones are done.
                await MainActor.run { self.seasonWork = [season: step] }
            }
            record(outcome)
        } catch let stopped as ShowFetchStopped {
            record(stopped.outcome)
            let count = stopped.outcome.started.count
            // What did start, and any episodes with no download yet.
            let started: String? = if let summary = Self.describe(stopped.outcome) {
                summary
            } else {
                switch count {
                case 0: nil
                case 1: String(localized: "1 episode on its way.")
                default: String(localized: "\(count) episodes on their way.")
                }
            }
            notice = [started, stopped.error.localizedDescription].compactMap { $0 }.joined(separator: " ")
        } catch {
            notice = error.localizedDescription
        }
        await finish()
    }

    func cancel(_ episode: ShowEpisode) async {
        guard let sonarrId else { return }
        do {
            try await client.cancelEpisodeDownload(sonarrId: sonarrId, season: episode.seasonNumber, episode: episode.episodeNumber)
        } catch {
            notice = error.localizedDescription
        }
        await load()
    }

    func clearNotice() { notice = nil }

    private func record(_ outcome: ShowFetchOutcome) {
        missingDownloads.formUnion(outcome.notFound)
        missingDownloads.subtract(outcome.started)
        notice = Self.describe(outcome)
    }

    private func finish() async {
        await load()
        await started()
    }

    /// What to say after getting: nothing when all went as asked.
    static func describe(_ outcome: ShowFetchOutcome) -> String? {
        let missing = outcome.notFound.count
        guard missing > 0 else { return nil }
        if outcome.started.isEmpty {
            return missing == 1
                ? String(localized: "Churn found no download of this episode yet.")
                : String(localized: "Churn found no downloads of these \(missing) episodes yet.")
        }
        return String(localized: "\(outcome.started.count) on their way. Churn found nothing for \(missing) yet.")
    }
}

// MARK: Words shared by every app's show page

extension ShowGetting {
    /// The line under an episode's title.
    func statusLine(for episode: ShowEpisode, runtime: (Int) -> String) -> String {
        switch action(for: episode) {
        case .play:
            if episode.played == true { return String(localized: "Watched") }
            return episode.runtimeMinutes.map(runtime) ?? ""
        case .get: return String(localized: "Not downloaded")
        case .importing: return String(localized: "Adding to library…")
        case .delayed: return String(localized: "Still waiting for the library")
        case .working: return String(localized: "Finding a download…")
        case let .downloading(progress):
            return String(localized: "Downloading · \(Int((progress * 100).rounded()))%")
        case let .upcoming(airDate):
            guard let day = airDate.flatMap(Self.day) else { return String(localized: "Coming soon") }
            return String(localized: "Airs \(day.formatted(.dateTime.month(.abbreviated).day().year()))")
        case .notFound:
            return episode.availability == .missing && canGet
                ? String(localized: "No download found yet")
                : String(localized: "Not downloaded")
        }
    }

    /// A season's button: "Get Season 2", and under it how many episodes and how big.
    func seasonButton(for season: ShowSeason) -> (title: String, detail: String)? {
        switch action(for: season.seasonNumber) {
        case .none: return nil
        case let .get(count, bytes):
            let title = season.seasonNumber == 0
                ? String(localized: "Get Specials")
                : String(localized: "Get \(season.name)")
            return (title, Self.amount(episodes: count, bytes: bytes))
        case let .working(step):
            return (String(localized: "Getting \(season.name)"), Self.describe(step))
        }
    }

    /// "4 episodes · 8 GB".
    static func amount(episodes: Int, bytes: Double?) -> String {
        let count = String(localized: "\(episodes) episodes")
        guard let bytes, bytes > 0 else { return count }
        return "\(count) · \(Int64(bytes).formatted(.byteCount(style: .file)))"
    }

    static func describe(_ step: ShowFetchStep) -> String {
        switch step {
        case .adding: String(localized: "Adding…")
        case .finding: String(localized: "Finding the best download…")
        case let .starting(done, total) where total > 1: String(localized: "Starting \(done + 1) of \(total)…")
        case .starting: String(localized: "Starting…")
        }
    }

    private static func day(_ value: String) -> Date? {
        (try? Date(value, strategy: .iso8601.year().month().day()))
            ?? (try? Date(value, strategy: .iso8601))
    }
}
