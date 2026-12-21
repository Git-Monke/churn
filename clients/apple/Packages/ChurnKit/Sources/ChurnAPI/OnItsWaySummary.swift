import Foundation

/// What the iPhone's Live Activity shows: the titles actually moving (being
/// found, downloading, waiting in the queue, going into the library), the
/// nearest to done first. Requests that aren't downloading yet aren't news
/// on a lock screen, so they're left out.
public struct OnItsWaySummary: Codable, Hashable, Sendable {
    public struct Item: Codable, Hashable, Sendable, Identifiable {
        public enum Stage: String, Codable, Hashable, Sendable {
            case finding, waiting, downloading, importing, ready
        }

        public let key: String
        public let title: String
        public let stage: Stage
        /// 0 to 1 while downloading.
        public let progress: Double?
        /// When the download should finish, while the download client can tell.
        /// With `started`, lets the lock screen move the bar on its own
        /// between updates.
        public let finishes: Date?
        /// When the download would have started at its current pace.
        public let started: Date?

        public var id: String { key }

        public init(key: String, title: String, stage: Stage, progress: Double? = nil,
                    finishes: Date? = nil, started: Date? = nil) {
            self.key = key
            self.title = title
            self.stage = stage
            self.progress = progress
            self.finishes = finishes
            self.started = started
        }
    }

    /// Up to `shown`, nearest to done first.
    public let items: [Item]
    /// How many more are moving than `items` holds.
    public let more: Int

    public static let shown = 3

    public init(items: [Item], more: Int = 0) {
        self.items = items
        self.more = more
    }

    public var lead: Item? { items.first }

    /// What is moving now, or nil when nothing is.
    public static func make(_ arrivals: [Arrival], status: (Arrival) -> Arrival.Status, now: Date) -> Self? {
        let moving = arrivals.compactMap { arrival -> Item? in
            guard arrival.readyAt == nil else { return nil }
            switch status(arrival) {
            case .fetching, .starting:
                return Item(key: arrival.key, title: arrival.title, stage: .finding)
            case .waiting, .attention:
                return Item(key: arrival.key, title: arrival.title, stage: .waiting)
            case .importing:
                return Item(key: arrival.key, title: arrival.title, stage: .importing, progress: 1)
            case let .downloading(progress, secondsLeft):
                let finishes = secondsLeft.map { now.addingTimeInterval(TimeInterval($0)) }
                // Back-dated so the bar sits at `progress` now and fills at
                // the current pace.
                let started = secondsLeft.flatMap { left -> Date? in
                    guard progress > 0, progress < 1 else { return nil }
                    return now.addingTimeInterval(-Double(left) * progress / (1 - progress))
                }
                return Item(key: arrival.key, title: arrival.title, stage: .downloading,
                            progress: progress, finishes: finishes, started: started)
            case .requested, .notStarted, .noCopy, .failed, .ready:
                return nil
            }
        }
        guard !moving.isEmpty else { return nil }
        let sorted = moving.sorted { a, b in
            if a.stage.rank != b.stage.rank { return a.stage.rank < b.stage.rank }
            switch (a.finishes, b.finishes) {
            case let (x?, y?) where x != y: return x < y
            case (_?, nil): return true
            case (nil, _?): return false
            default: return (a.progress ?? 0) > (b.progress ?? 0)
            }
        }
        return Self(items: Array(sorted.prefix(shown)), more: max(sorted.count - shown, 0))
    }

    /// The last thing shown, once nothing is moving: what has just arrived.
    public static func arrived(_ arrivals: [Arrival]) -> Self? {
        let ready = arrivals.filter { $0.readyAt != nil && !$0.seen }
            .sorted { ($0.readyAt ?? .distantPast) > ($1.readyAt ?? .distantPast) }
            .map { Item(key: $0.key, title: $0.title, stage: .ready) }
        guard !ready.isEmpty else { return nil }
        return Self(items: Array(ready.prefix(shown)), more: max(ready.count - shown, 0))
    }
}

extension OnItsWaySummary.Item.Stage {
    /// Nearest to done first.
    var rank: Int {
        switch self {
        case .ready: 0
        case .importing: 1
        case .downloading: 2
        case .waiting: 3
        case .finding: 4
        }
    }
}
