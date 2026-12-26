import ChurnAPI
import Foundation

/// Where an app keeps its pairing. The apps use the Keychain (`PhoneKeychain`,
/// `CredentialStore`); unit tests keep it in memory.
protocol PairingStore {
    func load() -> Household?
    func save(_ household: Household) throws
    func delete()
}

/// Churn's session cookie, which posters and streams need. The apps use
/// `HTTPCookieStorage.shared`; unit tests a jar of their own.
protocol CookieJar: AnyObject {
    func setCookie(_ cookie: HTTPCookie)
    func deleteCookie(_ cookie: HTTPCookie)
    func cookies(for url: URL) -> [HTTPCookie]?
}

extension HTTPCookieStorage: CookieJar {}

enum UnitTests {
    /// The app was launched to host unit tests: it shows nothing and starts
    /// nothing, so the tests own every model they make.
    static var running: Bool {
        ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
    }
}

/// A pairing kept in memory only: the demo's, so a demo launch never
/// touches the real pairing in the Keychain.
final class InMemoryPairingStore: PairingStore {
    private var household: Household?

    func load() -> Household? { household }
    func save(_ household: Household) throws { self.household = household }
    func delete() { household = nil }
}

enum DemoStorage {
    /// Preferences of the demo's own, emptied at each demo launch, so it
    /// never reads or writes the real ones (the saved address, On Its Way).
    static func defaults() -> UserDefaults {
        let name = "org.example.churn.demo.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        return defaults
    }
}
