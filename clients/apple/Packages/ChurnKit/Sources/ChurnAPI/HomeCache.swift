import Foundation

/// What Home showed for one person last time: the next launch shows it at
/// once, then checks the sign-in and refreshes behind it, instead of waiting
/// on the network before showing anything.
public struct HomeSnapshot: Codable, Sendable, Equatable {
    /// Bumped when the saved shape changes, so an old file is ignored, not misread.
    public static let currentVersion = 1

    public let version: Int
    public let library: [LibraryItem]
    public let continueWatching: [ContinueWatchingItem]

    public init(library: [LibraryItem], continueWatching: [ContinueWatchingItem]) {
        version = Self.currentVersion
        self.library = library
        self.continueWatching = continueWatching
    }
}

/// One file per person, in a folder the system may empty when space is short;
/// then the app simply waits for the network, as before.
public struct HomeCache: Sendable {
    public let folder: URL

    public init(folder: URL) { self.folder = folder }

    /// The app's own: in Caches, which on a shared Apple TV is the current user's.
    public static func shared() -> HomeCache {
        HomeCache(folder: URL.cachesDirectory.appending(path: "Home", directoryHint: .isDirectory))
    }

    public func file(for personId: String) -> URL {
        let safe = personId.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
        return folder.appending(path: "\(safe.isEmpty ? "unknown" : safe).json")
    }

    public func load(for personId: String) -> HomeSnapshot? {
        guard let data = try? Data(contentsOf: file(for: personId)),
              let snapshot = try? JSONDecoder().decode(HomeSnapshot.self, from: data),
              snapshot.version == HomeSnapshot.currentVersion else { return nil }
        return snapshot
    }

    public func save(_ snapshot: HomeSnapshot, for personId: String) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try JSONEncoder().encode(snapshot).write(to: file(for: personId), options: Self.writeOptions)
    }

    /// macOS refuses file protection on an ordinary volume (EPERM), which only
    /// matters for running the tests on a Mac; the app runs on tvOS.
    #if os(macOS)
    static let writeOptions: Data.WritingOptions = [.atomic]
    #else
    static let writeOptions: Data.WritingOptions = [.atomic, .completeFileProtection]
    #endif

    /// Someone was unpaired from this Apple TV.
    public func remove(for personId: String) {
        try? FileManager.default.removeItem(at: file(for: personId))
    }

    /// Everyone was unpaired.
    public func clear() {
        try? FileManager.default.removeItem(at: folder)
    }
}
