import Foundation
#if os(macOS)
import Security
#endif

// The Top Shelf: what the Apple TV home screen shows above the dock when
// Churn's icon is highlighted. The extension that draws it can't sign in to
// Churn, so the app saves what to show, and the artwork, where both can read it.

/// A `churn://` link the Top Shelf opens the app with.
public enum DeepLink: Hashable, Sendable {
    /// Play a movie or episode, resuming where it was left.
    case play(itemId: String)
    /// Open a movie's or show's page.
    case title(itemId: String)

    public static let scheme = "churn"

    public var url: URL {
        var parts = URLComponents()
        parts.scheme = Self.scheme
        switch self {
        case .play(let id): parts.host = "play"; parts.path = "/" + id
        case .title(let id): parts.host = "title"; parts.path = "/" + id
        }
        return parts.url!
    }

    public init?(url: URL) {
        guard url.scheme == Self.scheme else { return nil }
        let id = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !id.isEmpty, !id.contains("/") else { return nil }
        switch url.host {
        case "play": self = .play(itemId: id)
        case "title": self = .title(itemId: id)
        default: return nil
        }
    }
}

/// What the Top Shelf shows, saved by the app for the person watching.
public struct TopShelfSnapshot: Codable, Sendable, Equatable {
    public struct Entry: Codable, Sendable, Equatable, Identifiable {
        /// The movie or episode to play.
        public let id: String
        public let title: String
        /// "S2, E5 · The Episode", for an episode.
        public let subtitle: String?
        /// How far through, 0 to 1; nil for an episode not started.
        public let progress: Double?
        /// The page selecting it opens: the movie, or the episode's show.
        public let pageId: String
        /// The Jellyfin item whose wide image to show.
        public let imageItemId: String
        public let imageKind: String

        public init(id: String, title: String, subtitle: String?, progress: Double?,
                    pageId: String, imageItemId: String, imageKind: String) {
            self.id = id
            self.title = title
            self.subtitle = subtitle
            self.progress = progress
            self.pageId = pageId
            self.imageItemId = imageItemId
            self.imageKind = imageKind
        }
    }

    public let inProgress: [Entry]
    public let upNext: [Entry]
    /// Asked for on this Apple TV, arrived, and not watched yet.
    public var ready: [Entry] = []

    public var isEmpty: Bool { inProgress.isEmpty && upNext.isEmpty && ready.isEmpty }

    public static let empty = TopShelfSnapshot(inProgress: [], upNext: [])

    public init(inProgress: [Entry], upNext: [Entry], ready: [Entry] = []) {
        self.inProgress = inProgress
        self.upNext = upNext
        self.ready = ready
    }

    private enum CodingKeys: String, CodingKey { case inProgress, upNext, ready }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        inProgress = try c.decode([Entry].self, forKey: .inProgress)
        upNext = try c.decode([Entry].self, forKey: .upNext)
        // Saved before builds that had it.
        ready = try c.decodeIfPresent([Entry].self, forKey: .ready) ?? []
    }

    /// A library title that has just arrived, as a Top Shelf tile.
    public static func readyEntry(_ item: LibraryItem) -> Entry {
        Entry(id: item.id, title: item.name, subtitle: nil, progress: nil, pageId: item.id,
              imageItemId: item.id, imageKind: ChurnClient.ImageKind.backdrop.rawValue)
    }

    /// The most the Top Shelf shows in a row.
    public static let rowLimit = 10

    /// Built from Continue watching, as Home splits it.
    /// - Parameter episodeLabel: "S2, E5", in the viewer's language.
    public init(_ items: [ContinueWatchingItem], episodeLabel: (Int, Int) -> String) {
        func entry(_ item: ContinueWatchingItem) -> Entry {
            var subtitle: String?
            if item.kind == .episode {
                let number = zip(item.seasonNumber, item.episodeNumber).map(episodeLabel)
                subtitle = [number, item.episodeTitle].compactMap { $0 }.joined(separator: " · ")
                if subtitle?.isEmpty == true { subtitle = nil }
            }
            let started = item.upNext != true && item.positionTicks > 0
            let progress = started ? min(max(item.playedPercentage / 100, 0), 1) : nil
            // An episode's own still is the wide picture of it; a movie's is its backdrop.
            return Entry(id: item.id, title: item.title, subtitle: subtitle, progress: progress,
                         pageId: item.kind == .episode ? (item.seriesId ?? item.id) : item.id,
                         imageItemId: item.id,
                         imageKind: item.wideImageKind.rawValue)
        }
        inProgress = items.filter { $0.upNext != true }.prefix(Self.rowLimit).map(entry)
        upNext = items.filter { $0.upNext == true }.prefix(Self.rowLimit).map(entry)
    }

    public var entries: [Entry] { ready + inProgress + upNext }
}

private func zip<A, B>(_ a: A?, _ b: B?) -> (A, B)? {
    guard let a, let b else { return nil }
    return (a, b)
}

/// Where the snapshot and its artwork live: a folder both the app and its
/// extension can read (their shared App Group). The Apple TV's Top Shelf and
/// the iPhone's widgets each have a folder.
public struct TopShelfStore: Sendable {
    public static let appGroup = "group.org.example.churn"
    /// The Apple TV's Top Shelf.
    public static let topShelfFolder = "TopShelf"
    /// The Home Screen and desktop widgets (iPhone, iPad and Mac).
    public static let widgetsFolder = "Widgets"

    public let folder: URL

    public init(folder: URL) { self.folder = folder }

    /// The shared folder, or nil if this build lacks the App Group.
    public static func shared(_ name: String = topShelfFolder) -> TopShelfStore? {
        #if os(macOS)
        // A Mac hands out the folder whether or not the build claims the
        // group, then asks the person for access to "data from other apps".
        // Debug builds are signed ad hoc and can't claim it.
        guard claimsAppGroup else { return nil }
        #endif
        guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)
        else { return nil }
        return TopShelfStore(folder: container.appending(path: name, directoryHint: .isDirectory))
    }

    #if os(macOS)
    private static var claimsAppGroup: Bool {
        guard let task = SecTaskCreateFromSelf(nil),
              let groups = SecTaskCopyValueForEntitlement(task, "com.apple.security.application-groups" as CFString, nil)
                as? [String]
        else { return false }
        return groups.contains(appGroup)
    }
    #endif

    private var snapshotFile: URL { folder.appending(path: "snapshot.json") }
    private var onItsWayFile: URL { folder.appending(path: "on-its-way.json") }

    /// What is on its way, or just arrived, for the On Its Way widget.
    public func loadOnItsWay() -> OnItsWaySummary? {
        guard let data = try? Data(contentsOf: onItsWayFile) else { return nil }
        return try? JSONDecoder().decode(OnItsWaySummary.self, from: data)
    }

    /// Nil means nothing is on its way.
    public func saveOnItsWay(_ summary: OnItsWaySummary?) throws {
        guard let summary else {
            try? FileManager.default.removeItem(at: onItsWayFile)
            return
        }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try JSONEncoder().encode(summary).write(to: onItsWayFile, options: .atomic)
    }

    /// The artwork file for an entry, whether or not it has been saved yet.
    public func imageFile(for entry: TopShelfSnapshot.Entry) -> URL {
        let safe = entry.imageItemId.filter { $0.isLetter || $0.isNumber || $0 == "-" }
        return folder.appending(path: "\(safe)-\(entry.imageKind).jpg")
    }

    public func load() -> TopShelfSnapshot {
        guard let data = try? Data(contentsOf: snapshotFile),
              let snapshot = try? JSONDecoder().decode(TopShelfSnapshot.self, from: data) else { return .empty }
        return snapshot
    }

    /// Saves the snapshot, and deletes artwork no entry uses any more.
    public func save(_ snapshot: TopShelfSnapshot) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try JSONEncoder().encode(snapshot).write(to: snapshotFile, options: .atomic)
        let keep = Set(snapshot.entries.map { imageFile(for: $0).lastPathComponent })
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        for file in files where file.pathExtension == "jpg" && !keep.contains(file.lastPathComponent) {
            try? FileManager.default.removeItem(at: file)
        }
    }

    public func saveImage(_ data: Data, for entry: TopShelfSnapshot.Entry) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try data.write(to: imageFile(for: entry), options: .atomic)
    }

    public func hasImage(for entry: TopShelfSnapshot.Entry) -> Bool {
        FileManager.default.fileExists(atPath: imageFile(for: entry).path)
    }

    /// Empties the Top Shelf or widgets, as when the person watching signs out.
    public func clear() {
        try? FileManager.default.removeItem(at: folder)
    }
}
