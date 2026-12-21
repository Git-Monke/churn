import ChurnAPI
import Foundation

/// iCloud's key-value store for the settings that follow a person between
/// their devices: the server address and the captions choice (ECOSYSTEM.md).
@MainActor
enum CloudSettings {
    static var store: NSUbiquitousKeyValueStore {
        _ = started
        return .default
    }

    /// Runs when another of the person's devices changes a setting.
    static func onChange(_ action: @escaping @MainActor () -> Void) {
        _ = started
        NotificationCenter.default.addObserver(forName: NSUbiquitousKeyValueStore.didChangeExternallyNotification,
                                               object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { action() }
        }
    }

    /// Fetches what iCloud has, once.
    private static let started: Void = { NSUbiquitousKeyValueStore.default.synchronize() }()
}
