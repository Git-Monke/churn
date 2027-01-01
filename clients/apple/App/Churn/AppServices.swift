import ChurnAPI
import Foundation
import TVServices
import UIKit

extension CredentialStore: PairingStore {}

/// Everything `AppModel` reaches outside itself. The app uses `live()`; unit
/// tests pass their own, so no test touches the Keychain, the real
/// preferences, the network or the Top Shelf.
@MainActor
struct AppServices {
    var transport: any HTTPTransport
    var store: any PairingStore
    var defaults: UserDefaults
    /// iCloud's key-value store, which shares the server address with the
    /// person's other devices. Nil keeps it here.
    var cloud: (any CloudValues)? = nil
    var cookies: any CookieJar
    var homeCache: HomeCache
    /// Where the Top Shelf extension reads Continue Watching, or nil without the app group.
    var topShelf: TopShelfStore?
    /// Asks tvOS to redraw the Top Shelf.
    var reloadTopShelf: () -> Void
    /// An address to try first when looking for Churn (Info.plist's ChurnServer).
    var builtInServer: String?
    /// The Apple TV is sending 4K to the TV, so a 4K download is worth its
    /// size. Set to 1080p, it isn't.
    var screen4K: () -> Bool
    /// The made-up Churn in memory (CHURN_DEMO=1, Debug builds only).
    var demo = false
    /// Made-up On Its Way entries in every state (CHURN_DEMO_ARRIVALS=1, Debug builds only).
    var demoArrivals = false
    /// How long to wait between asks whether a pairing was approved.
    var wait: @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    /// Tells iPhones and Macs on this Wi-Fi which code the TV shows. Says
    /// nothing unless given.
    var nearby: any NearbyAnnouncing = SilentAnnouncer()

    static func live() -> AppServices {
        #if DEBUG
        let environment = ProcessInfo.processInfo.environment
        let demo = environment["CHURN_DEMO"] == "1"
        let demoArrivals = environment["CHURN_DEMO_ARRIVALS"] == "1"
        let transport: any HTTPTransport = demo ? DemoServer(artwork: ProcessInfo.processInfo.environment["CHURN_DEMO_IMAGES"] != "0") : URLSessionTransport()
        #else
        let demo = false, demoArrivals = false
        let transport: any HTTPTransport = URLSessionTransport()
        #endif
        let builtIn = Bundle.main.object(forInfoDictionaryKey: "ChurnServer") as? String
        // The demo keeps its pairing, preferences and Home in places of its
        // own, so a demo launch leaves the real pairing as it was.
        return AppServices(
            transport: transport,
            store: demo ? InMemoryPairingStore() : CredentialStore(),
            defaults: demo ? DemoStorage.defaults() : .standard,
            cloud: demo ? nil : CloudSettings.store,
            cookies: HTTPCookieStorage.shared,
            homeCache: demo ? HomeCache(folder: URL.cachesDirectory.appending(path: "Home-demo", directoryHint: .isDirectory))
                : .shared(),
            topShelf: demo ? nil : .shared(),
            reloadTopShelf: { TVTopShelfContentProvider.topShelfContentDidChange() },
            builtInServer: builtIn?.isEmpty == false ? builtIn : nil,
            screen4K: {
                let screens = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.screen }
                return (screens.map(\.nativeBounds.width).max() ?? 0) >= 3840
            },
            demo: demo, demoArrivals: demoArrivals,
            nearby: demo ? SilentAnnouncer() : NearbyAnnouncer())
    }
}
