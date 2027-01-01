import Foundation

// On its way: a view of what Churn is getting, from the press until it can be
// played. It lists everything Churn is downloading (/api/activity), however it
// was started, and everything requested by anyone that isn't in the library
// yet (/api/library/requested), plus what was pressed on this Apple TV a
// moment ago. Each entry is put together from what the app is doing itself
// (requesting, finding a copy, starting), Churn's download, and the library.
// The list is kept per person on this Apple TV, so each person's "seen"
// and "ready" are their own, and a title stays until it is watched.

/// A title on its way.
public struct Arrival: Codable, Sendable, Hashable, Identifiable {
    /// The search key, "movie:<tmdb id>" or "series:<tvdb id>".
    public let key: String
    public let kind: SearchResult.Kind
    public let title: String
    public let year: Int?
    public let imageUrl: String?
    public let tmdbId: Int?
    public let tvdbId: Int?
    public var requestedAt: Date
    /// The last try ended without a download starting.
    public var problem: Problem?
    /// When it was first seen in the library.
    public var readyAt: Date?
    /// Opened or played since it became ready.
    public var seen = false
    /// A download was started for it (from this app). Nil when not known.
    public var started: Bool?
    /// Radarr or Sonarr has the file and the library doesn't list it yet.
    public var imported: Bool?
    /// Activity can disappear before either the request or library catches up.
    fileprivate var leftActivityAt: Date?
    /// Radarr's or Sonarr's id, once known: from Churn's requested list, or
    /// from this app starting the download. Matches a download Churn can't
    /// name yet.
    public var arrId: Int?

    public enum Problem: Codable, Sendable, Hashable {
        /// Churn searched and found nothing to download.
        case noCopy(String?)
        /// Something went wrong; the message says what.
        case failed(String)
    }

    public var id: String { key }

    public init(_ result: SearchResult, at date: Date) {
        key = result.key
        kind = result.kind
        title = result.title
        year = result.year
        imageUrl = result.imageUrl
        tmdbId = result.tmdbId
        tvdbId = result.tvdbId
        requestedAt = date
    }

    /// Something Churn says was requested and isn't in the library yet.
    public init(_ item: RequestedItem, at date: Date) {
        kind = item.kind
        key = kind == .movie ? "movie:\(item.tmdbId ?? item.arrId)" : "series:\(item.tvdbId ?? item.arrId)"
        title = item.title
        year = item.year
        imageUrl = item.imageUrl
        tmdbId = item.tmdbId
        tvdbId = item.tvdbId
        arrId = item.arrId
        requestedAt = date
    }

    /// Something Churn is downloading.
    public init(_ download: Download, at date: Date) {
        kind = download.kind
        switch (download.kind, download.tmdbId, download.tvdbId) {
        case (.movie, let id?, _): key = "movie:\(id)"
        case (.series, _, let id?): key = "series:\(id)"
        default: key = "download:\(download.key)"
        }
        title = download.title
        year = download.year
        imageUrl = download.imageUrl
        tmdbId = download.tmdbId
        tvdbId = download.tvdbId
        arrId = download.arrId
        requestedAt = date
    }

    /// The same title as this download, by TMDB/TVDB id or, when Churn
    /// hasn't named the download yet, by Radarr's or Sonarr's id.
    public func matches(_ download: Download) -> Bool {
        guard kind == download.kind else { return false }
        switch kind {
        case .movie: if let id = download.tmdbId { return id == tmdbId }
        case .series: if let id = download.tvdbId { return id == tvdbId }
        }
        return arrId != nil && arrId == download.arrId
    }

    /// The search result it came from, to ask again.
    public var result: SearchResult {
        SearchResult(key: key, kind: kind, title: title, year: year, overview: nil, imageUrl: imageUrl,
                     inLibrary: true, available: false, tmdbId: tmdbId, tvdbId: tvdbId, genres: nil)
    }

    /// Where it has got to.
    /// - Parameters:
    ///   - step: what this app is doing for it right now, if anything.
    ///   - download: Churn's download of it, if one is running.
    ///   - inLibrary: the library has it, so it can play.
    public func status(step: FetchStep?, download: Download?, inLibrary: Bool) -> Status {
        if let step { return .fetching(step) }
        if let download {
            switch download.status {
            case .downloading: return .downloading(progress: min(max(download.progress / 100, 0), 1),
                                                    secondsLeft: download.timeLeft.flatMap(Download.seconds(fromClock:)))
            case .queued: return .waiting
            case .importing: return .importing
            case .warning: return .attention
            }
        }
        // After the download, so a show getting a new episode shows its progress.
        if inLibrary { return .ready }
        if imported == true || leftActivityAt != nil { return .importing }
        switch problem {
        case .noCopy(let detail): return .noCopy(detail)
        case .failed(let message): return .failed(message)
        case nil:
            if kind == .series { return .requested }
            return started == true ? .starting : .notStarted
        }
    }

    public enum Status: Sendable, Equatable {
        case fetching(FetchStep)
        /// 0 to 1; time left when the download client can tell.
        case downloading(progress: Double, secondsLeft: Int?)
        /// In the download client's queue.
        case waiting
        /// Downloaded; Churn is moving it into the library.
        case importing
        /// The download client has a problem with it.
        case attention
        /// A download was started but hasn't shown up yet, or has just finished.
        case starting
        /// A movie Churn has but isn't downloading, and no download was started here.
        case notStarted
        /// A show: added to Churn; its seasons are chosen on the web.
        case requested
        case noCopy(String?)
        case failed(String)
        case ready

        /// Worth asking again from the TV.
        public var canRetry: Bool {
            switch self {
            case .noCopy, .failed, .notStarted: true
            default: false
            }
        }
    }
}

/// Everyone's list, per person, kept on this Apple TV.
public struct ArrivalList: Codable, Sendable, Equatable {
    public private(set) var items: [Arrival] = []

    public init(_ items: [Arrival] = []) { self.items = items }

    private static let pollingInterval: TimeInterval = 120
    private static let importPollingInterval: TimeInterval = 20

    /// How long a ready title stays on the list unless it is played first.
    public static let keepReady: TimeInterval = 3 * 86_400
    /// How long a title that never arrives stays on the list.
    public static let keepWaiting: TimeInterval = 30 * 86_400

    public subscript(key: String) -> Arrival? { items.first { $0.key == key } }

    /// Asked for (again): to the front, with any old problem cleared.
    public mutating func add(_ result: SearchResult, at date: Date) {
        items.removeAll { $0.key == result.key }
        items.insert(Arrival(result, at: date), at: 0)
    }

    public mutating func update(_ key: String, _ change: (inout Arrival) -> Void) {
        guard let index = items.firstIndex(where: { $0.key == key }) else { return }
        change(&items[index])
    }

    /// Compare consecutive successful activity reads before syncing with the
    /// cached requests. Return true when the library should be checked now.
    public mutating func observeDownloads(from previous: Downloads?, to latest: Downloads,
                                          at date: Date, lastCheck: Date) -> Bool {
        let elapsed = date.timeIntervalSince(lastCheck)
        var check = false
        for i in items.indices where items[i].readyAt == nil {
            let current = latest.download(for: items[i])
            if current != nil {
                items[i].leftActivityAt = nil
            } else if let old = previous?.download(for: items[i]) {
                // Don't throttle the transition itself, even just after a read.
                check = true
                if items[i].kind == .movie, old.status == .downloading || old.status == .importing {
                    items[i].leftActivityAt = date
                }
            }
            let finishing = current?.status == .importing || items[i].leftActivityAt != nil
            if previous == nil || elapsed >= (finishing ? Self.importPollingInterval : Self.pollingInterval) { check = true }
        }
        return check
    }

    /// Brings the list in line with Churn: adds what it is downloading and
    /// what anyone requested that isn't in the library yet, and drops what has
    /// left both lists without arriving (cancelled), unless it was asked for
    /// here in the last ten minutes or just left activity. Returns whether anything changed.
    /// - Parameter refreshedLibrary: both the library and requests were just read successfully.
    /// - Parameter inLibrary: the library already has it, so a request for it
    ///   (a show still getting episodes) is no news.
    @discardableResult
    public mutating func sync(requested: [RequestedItem], downloads: [Download], at date: Date,
                              refreshedLibrary: Bool = false, inLibrary: (Arrival) -> Bool) -> Bool {
        let before = items
        // Give indexing one normal polling interval. Only a fresh answer can
        // release a cancelled movie for retry, never a stale cache or failed read.
        if refreshedLibrary {
            for i in items.indices {
                guard let left = items[i].leftActivityAt, date.timeIntervalSince(left) >= Self.pollingInterval else { continue }
                items[i].leftActivityAt = nil
                items[i].started = nil
            }
        }
        var current = Set<String>()
        for download in downloads {
            let arrival = Arrival(download, at: date)
            // A download Churn hasn't named yet belongs to the title already
            // listed (or requested) with the same Radarr/Sonarr id, rather
            // than becoming a second, nameless entry.
            if arrival.key.hasPrefix("download:"), let arrId = download.arrId {
                let known = items.first { $0.key != arrival.key && $0.matches(download) }?.key
                    ?? requested.first { $0.kind == download.kind && $0.arrId == arrId }
                        .map { Arrival($0, at: date).key }
                if let known {
                    current.insert(known)
                    items.removeAll { $0.key == arrival.key }
                    continue
                }
            }
            current.insert(arrival.key)
            if !items.contains(where: { $0.key == arrival.key }) { items.append(arrival) }
        }
        for item in requested {
            let arrival = Arrival(item, at: date)
            current.insert(arrival.key)
            if let index = items.firstIndex(where: { $0.key == arrival.key }) {
                items[index].imported = item.available
                if items[index].arrId == nil { items[index].arrId = item.arrId }
            } else if !inLibrary(arrival) {
                var new = arrival
                new.imported = item.available
                items.append(new)
            }
        }
        items.removeAll { item in
            item.readyAt == nil && item.leftActivityAt == nil && !current.contains(item.key) && !inLibrary(item)
                && date.timeIntervalSince(item.requestedAt) > 600
        }
        return items != before
    }

    /// Marks what the library now has as ready. Returns those that just became ready.
    @discardableResult
    public mutating func arrived(_ inLibrary: (Arrival) -> Bool, at date: Date) -> [Arrival] {
        var arrived: [Arrival] = []
        for index in items.indices where items[index].readyAt == nil && inLibrary(items[index]) {
            items[index].readyAt = date
            items[index].leftActivityAt = nil
            items[index].problem = nil
            arrived.append(items[index])
        }
        return arrived
    }

    /// Drops what has been watched, or waited too long either way.
    public mutating func prune(at date: Date) {
        items.removeAll { item in
            if let readyAt = item.readyAt {
                return item.seen || date.timeIntervalSince(readyAt) > Self.keepReady
            }
            return date.timeIntervalSince(item.requestedAt) > Self.keepWaiting
        }
    }

    /// Ready and not yet opened: what the app's badge counts.
    public var unseenReady: [Arrival] { items.filter { $0.readyAt != nil && !$0.seen } }
}

public extension [LibraryItem] {
    /// The library's copy of something asked for, if it has arrived.
    func item(for arrival: Arrival) -> LibraryItem? {
        switch arrival.kind {
        case .movie: arrival.tmdbId.flatMap { id in first { $0.type == .movie && $0.tmdbId == id } }
        case .series: arrival.tvdbId.flatMap { id in first { $0.type == .series && $0.tvdbId == id } }
        }
    }
}

public extension Download {
    /// Churn's "hh:mm:ss" time left, in seconds.
    static func seconds(fromClock clock: String) -> Int? {
        let parts = clock.split(separator: ":").map { Int($0) }
        guard parts.count == 3, let h = parts[0], let m = parts[1], let s = parts[2] else { return nil }
        return h * 3600 + m * 60 + s
    }
}

public extension Downloads {
    func download(for arrival: Arrival) -> Download? {
        download(forKey: arrival.key) ?? download(for: arrival.result)
            ?? arrival.arrId.flatMap { download(kind: arrival.kind, arrId: $0) }
    }
}
