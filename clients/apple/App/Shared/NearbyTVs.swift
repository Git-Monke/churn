import Foundation
import Network

/// TVs signing in on this Wi-Fi. While a TV shows its code, it says so on the
/// local network (Bonjour); an iPhone or Mac nearby hears it and offers to
/// sign it in first. Churn still decides: the network only tells which
/// waiting device is in the room, and the person still checks the code.
enum NearbyTVs {
    /// Also listed in each app's Info.plist (NSBonjourServices).
    static let serviceType = "_churn-tv._tcp"
    /// The TXT record's key for the code the TV shows.
    static let codeKey = "code"

    /// The codes in a set of Bonjour results.
    static func codes(_ results: Set<NWBrowser.Result>) -> Set<String> {
        Set(results.compactMap { result in
            guard case let .bonjour(txt) = result.metadata else { return nil }
            return txt[codeKey].flatMap { $0.isEmpty ? nil : $0 }
        })
    }
}

#if os(tvOS)
/// The TV's side: says "here, showing this code" while it waits to be signed in.
@MainActor
protocol NearbyAnnouncing: AnyObject {
    func announce(code: String, name: String)
    func stop()
}

@MainActor
final class NearbyAnnouncer: NearbyAnnouncing {
    private var listener: NWListener?

    func announce(code: String, name: String) {
        stop()
        // Bonjour needs a listener to name; nobody is meant to connect to it.
        guard let listener = try? NWListener(using: .tcp) else { return }
        var txt = NWTXTRecord()
        txt[NearbyTVs.codeKey] = code
        listener.service = NWListener.Service(name: name, type: NearbyTVs.serviceType, txtRecord: txt)
        listener.newConnectionHandler = { $0.cancel() }
        listener.start(queue: .main)
        self.listener = listener
    }

    func stop() {
        listener?.cancel()
        listener = nil
    }
}

/// For tests and the demo: announces nothing.
@MainActor
final class SilentAnnouncer: NearbyAnnouncing {
    private(set) var announced: (code: String, name: String)?
    func announce(code: String, name: String) { announced = (code, name) }
    func stop() { announced = nil }
}
#else
/// The iPhone's and Mac's side: the codes of TVs waiting on this Wi-Fi.
@MainActor
protocol NearbyFinding: AnyObject {
    /// Called with every change, on the main actor.
    var changed: @MainActor (Set<String>) -> Void { get set }
    func start()
    func stop()
}

@MainActor
final class NearbyBrowser: NearbyFinding {
    var changed: @MainActor (Set<String>) -> Void = { _ in }
    private var browser: NWBrowser?

    func start() {
        guard browser == nil else { return }
        let browser = NWBrowser(for: .bonjourWithTXTRecord(type: NearbyTVs.serviceType, domain: nil), using: .tcp)
        browser.browseResultsChangedHandler = { [weak self] results, _ in
            let codes = NearbyTVs.codes(results)
            MainActor.assumeIsolated { self?.changed(codes) }
        }
        browser.start(queue: .main)
        self.browser = browser
    }

    func stop() {
        browser?.cancel()
        browser = nil
        changed([])
    }
}

/// For tests and the demo: finds what it is told to.
@MainActor
final class NoNearbyTVs: NearbyFinding {
    var changed: @MainActor (Set<String>) -> Void = { _ in }
    private(set) var running = false
    func start() { running = true }
    func stop() { running = false }
    /// Tests: as though these TVs were heard.
    func hear(_ codes: Set<String>) { changed(codes) }
}
#endif
