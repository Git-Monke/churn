import ChurnAPI
import Foundation
@testable import Churn

/// Ready notices, recorded instead of shown.
@MainActor
final class FakeNotices: ReadyNoticing {
    private(set) var asked = 0
    private(set) var posted: [[Arrival]] = []
    private(set) var clears = 0
    private(set) var checks: [Bool] = []

    func askIfNeeded() async { asked += 1 }
    func post(_ arrivals: [Arrival], image: (String?) -> URL?) async { posted.append(arrivals) }
    func clear() { clears += 1 }
    func scheduleCheck(waiting: Bool) { checks.append(waiting) }

    var allPosted: [Arrival] { posted.flatMap { $0 } }
}

/// The Live Activity, recorded instead of shown.
@MainActor
final class FakeActivity: LiveActivityShowing {
    var tokenChanged: @Sendable (Data) async -> Void = { _ in }
    private(set) var shown: [(moving: OnItsWaySummary?, arrived: OnItsWaySummary?)] = []
    private(set) var ends = 0

    func show(_ moving: OnItsWaySummary?, arrived: OnItsWaySummary?) async { shown.append((moving, arrived)) }
    func endAll() async { ends += 1 }
}

/// Spotlight's copy of the library, recorded instead of indexed.
@MainActor
final class FakeSpotlight: LibraryIndexing {
    private(set) var updates: [[String]] = []
    private(set) var removals = 0

    func update(_ library: [ChurnAPI.LibraryItem]) async { updates.append(library.map(\.id)) }
    func removeAll() async { removals += 1 }
}

/// How often the model asked WidgetKit to redraw the widgets.
@MainActor
final class WidgetReloads {
    var count = 0
}

/// Face ID, answered by the test.
@MainActor
final class FakeOwnerCheck {
    var passes = true
    private(set) var reasons: [String] = []

    func confirm(_ reason: String) -> Bool {
        reasons.append(reason)
        return passes
    }
}

/// A phone model with fakes for everything outside it, and the fakes, so a
/// test can look at what the model did.
@MainActor
struct PhoneRig {
    let churn = StubChurn()
    let store: MemoryPairingStore
    let defaults: UserDefaults
    let cookies = MemoryCookieJar()
    let notices = FakeNotices()
    let activity = FakeActivity()
    let spotlight = FakeSpotlight()
    let folder = freshFolder()
    /// The widgets' files, in a folder of this test's own.
    let widgets = TopShelfStore(folder: freshFolder())
    let widgetReloads = WidgetReloads()
    /// This test's own iCloud.
    let cloud = InMemoryCloudValues()
    let owner = FakeOwnerCheck()
    let push = NoRemotePush()
    let nearby = NoNearbyTVs()
    let model: PhoneModel

    init(signedIn: Household? = nil, builtInServer: String? = nil, savedAddress: String? = nil, demo: Bool = false,
         defaults: UserDefaults = freshDefaults(), cloudAddress: String? = nil,
         wait: @escaping @Sendable (Duration) async throws -> Void = { _ in
             try Task.checkCancellation()
             await Task.yield()
         }) {
        self.defaults = defaults
        if let cloudAddress { cloud.set(cloudAddress, forKey: "serverAddress") }
        store = MemoryPairingStore(signedIn)
        if let savedAddress { defaults.set(savedAddress, forKey: "serverAddress") }
        let offline = OfflineLibrary(directory: folder, sessions: nil, artwork: churn)
        model = PhoneModel(services: PhoneServices(
            transport: churn, store: store, defaults: defaults, cloud: cloud, cookies: cookies, notices: notices,
            activity: activity, offline: offline, spotlight: spotlight,
            widgets: widgets, reloadWidgets: { [widgetReloads] in widgetReloads.count += 1 },
            builtInServer: builtInServer, demo: demo,
            wait: wait,
            confirmOwner: { [owner] in owner.confirm($0) }, push: push, nearby: nearby))
    }

    /// Signed in as Sam and showing the library.
    static func ready() async -> PhoneRig {
        let rig = PhoneRig(signedIn: household())
        await rig.model.start()
        return rig
    }
}

/// Churn's sign-in page: closed at once by the person, sent back by Churn
/// once signed in, or left open.
@MainActor
final class FakeApprovalPage: ApprovalPage {
    private(set) var opened: [URL] = []
    var closes = false
    var signsIn = false

    func present(_ url: URL) async throws {
        opened.append(url)
        // Closed by the person, as ASWebAuthenticationSession reports it.
        if closes { throw URLError(.userCancelledAuthentication) }
        // Churn's page redirected to churn://signed-in.
        if signsIn { return }
        // Open until the sign-in finishes and cancels it.
        try await Task.sleep(for: .seconds(60))
    }
}
