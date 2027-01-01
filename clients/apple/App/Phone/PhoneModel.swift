import ChurnAPI
import Observation
import SwiftUI

/// Churn's page said this device was signed in, but its approval never
/// reached the app.
private struct SignInUnfinished: LocalizedError {
    let device: String
    var errorDescription: String? {
        String(localized: "Churn didn't finish signing in this \(device). Try again.")
    }
}

/// The state of the iPhone, iPad and Mac apps: finding Churn, signing in by
/// pairing, the library (to know what the household has), and getting
/// titles. The work itself is ChurnKit's, shared with the Apple TV app.
@MainActor @Observable
final class PhoneModel {
    enum Phase: Equatable {
        case launching
        /// Looking for Churn without anyone typing.
        case finding
        /// Churn wasn't found: ask for its address.
        case address
        /// Churn is at this address; sign in to it.
        case signIn(URL)
        /// Waiting for the approval in Churn's own page.
        case approving(URL)
        /// Showing this code until the person's iPhone signs this device in.
        case waitingForPhone(URL, code: String)
        case ready
    }

    var phase: Phase = .launching
    var address: String
    var message: String?

    private(set) var client: ChurnClient?
    private(set) var user: AuthUser?
    private(set) var library: [ChurnAPI.LibraryItem] = [] {
        didSet {
            movies = library.filter { $0.type == .movie }
            shows = library.filter { $0.type == .series }
        }
    }
    private(set) var movies: [ChurnAPI.LibraryItem] = []
    private(set) var shows: [ChurnAPI.LibraryItem] = []
    /// Shared with every device through Churn, so a movie started here
    /// resumes on the TV, and the other way round.
    private(set) var continueWatching: [ContinueWatchingItem] = []
    /// What's playing, full screen.
    var playing: PlayRequest?
    /// Counts ⌘F presses; the tabs open Search when it changes.
    var searchRequested = 0
    /// Where a link, Siri, Spotlight or Handoff asked to go. The app's views
    /// take it and set it back to nil (`Destinations.swift`).
    var destination: Destination?
    /// Saved on this iPhone, to watch without a connection.
    let offline: OfflineLibrary
    /// A TV (or another device) showing a code, waiting for someone to sign
    /// it in: this app offers to, as its person.
    private(set) var waitingDevice: WaitingDevice?
    /// Signing the waiting device in.
    private(set) var signingInDevice = false
    /// Why the last device couldn't be signed in.
    var deviceProblem: String?
    /// Codes shown by TVs on this Wi-Fi, heard over Bonjour.
    private(set) var nearbyCodes: Set<String> = []
    /// Whether Churn answered the last time the app asked.
    private(set) var reachable = true
    private(set) var arrivals = ArrivalList()
    private(set) var fetchSteps: [String: FetchStep] = [:]
    private(set) var downloads = Downloads()

    @ObservationIgnored private let store: any PairingStore
    @ObservationIgnored private let transport: any HTTPTransport
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let cookies: any CookieJar
    @ObservationIgnored private let notices: any ReadyNoticing
    @ObservationIgnored private let activity: any LiveActivityShowing
    @ObservationIgnored private let spotlight: (any LibraryIndexing)?
    @ObservationIgnored private let widgets: TopShelfStore?
    @ObservationIgnored private let reloadWidgets: @MainActor () -> Void
    @ObservationIgnored private var widgetsTask: Task<Void, Never>?
    /// Continue Watching has come from Churn since signing in, so an empty
    /// list means nothing to continue, not "couldn't ask" (offline).
    @ObservationIgnored private var continueWatchingKnown = false
    @ObservationIgnored private let builtInServer: String?
    /// The address found or typed, here and on the person's other devices.
    @ObservationIgnored private let server: ServerMemory
    @ObservationIgnored private let demo: Bool
    @ObservationIgnored private let wait: @Sendable (Duration) async throws -> Void
    @ObservationIgnored private var requested: [RequestedItem]?
    @ObservationIgnored private var downloadsKnown = false
    /// When the library was last loaded. Internal so tests can age it.
    @ObservationIgnored var lastLibraryCheck = Date.distantPast
    /// Open this long with no reload: look again, for what others added.
    static let libraryMaxAge: TimeInterval = 300
    /// Back in front after this long: look again.
    static let reloadOnReturnAfter: TimeInterval = 30
    @ObservationIgnored private var pairingTask: Task<Void, Never>?
    /// Asked for before anyone was signed in: done once the library opens.
    @ObservationIgnored private var whenReady: [@MainActor () -> Void] = []
    /// The first look at the library since signing in has finished (or
    /// failed, offline), so a queued action sees the library, not an empty list.
    @ObservationIgnored private var libraryLoaded = false
    /// Counts sign-outs, so a first look that ends after one doesn't mark the
    /// next sign-in's library loaded.
    @ObservationIgnored private var signOuts = 0
    /// Who is signed in, from the saved sign-in, so On Its Way loads and
    /// saves even when Churn can't be asked (offline, or a background launch).
    @ObservationIgnored private var personId: String?
    @ObservationIgnored private let confirmOwner: @MainActor (String) async -> Bool
    /// Waiting devices the person answered or put off, by code.
    @ObservationIgnored private var answeredDevices: Set<String> = []
    @ObservationIgnored private let push: any RemotePushing
    @ObservationIgnored private var needsPushRegistration = false
    @ObservationIgnored private let nearby: any NearbyFinding

    init(services: PhoneServices = .live()) {
        store = services.store
        transport = services.transport
        defaults = services.defaults
        cookies = services.cookies
        notices = services.notices
        activity = services.activity
        spotlight = services.spotlight
        widgets = services.widgets
        reloadWidgets = services.reloadWidgets
        builtInServer = services.builtInServer
        demo = services.demo
        wait = services.wait
        confirmOwner = services.confirmOwner
        offline = services.offline
        push = services.push
        nearby = services.nearby
        server = ServerMemory(defaults: services.defaults, cloud: services.cloud)
        address = server.saved ?? ""
        push.signInAlert = { [weak self] in
            guard let self else { return }
            Task { await self.checkWaitingDevices() }
        }
        nearby.changed = { [weak self] codes in self?.heard(codes) }
        push.answered = { [weak self] device, allow in await self?.answerFromAlert(device, allow: allow) }
    }

    // MARK: Signing in

    func start() async {
        guard phase == .launching else { return }
        if demo {
            store.delete()
            phase = .signIn(Demo.baseURL)
            return
        }
        if let saved = store.load(), let person = saved.current {
            personId = person.userId
            await open(ChurnClient(baseURL: saved.baseURL, token: person.token, transport: transport), checking: true)
            return
        }
        phase = .finding
        let candidates = ServerDiscovery.candidates(saved: address.isEmpty ? nil : address, builtIn: builtInServer)
        if let found = await ServerDiscovery(transport: transport).find(candidates) {
            phase = .signIn(found)
        } else {
            phase = .address
        }
    }

    /// The address someone typed.
    func connect() async {
        message = nil
        let candidates = ServerDiscovery.typed(address)
        guard !candidates.isEmpty else {
            message = ChurnError.invalidAddress.localizedDescription
            return
        }
        phase = .finding
        if let found = await ServerDiscovery(transport: transport).find(candidates) {
            phase = .signIn(found)
        } else {
            message = String(localized: "Couldn't reach a Churn at that address. Check it, and that this \(ThisDevice.name) is on the same network or tailnet.")
            phase = .address
        }
    }

    func changeServer() {
        pairingTask?.cancel()
        message = nil
        phase = .address
    }

    /// Signs in the way an Apple TV does, without a password in the app:
    /// Churn makes a pairing code and its one-step sign-in page opens in a
    /// browser sheet, where Continue and a passkey approve this device (or the
    /// approve page, on an older Churn). This iPhone then gets its own token.
    func signIn(presenting approval: any ApprovalPage) {
        guard case let .signIn(baseURL) = phase else { return }
        message = nil
        pairingTask?.cancel()
        pairingTask = Task {
            let client = ChurnClient(baseURL: baseURL, transport: transport)
            let showsPage = !demo
            do {
                let start = try await client.startPairing(deviceName: String(localized: "Churn on \(ThisDevice.name)"),
                                                          kind: Self.deviceKind)
                guard let signInURL = client.signInURL(start) else { throw ChurnError.invalidAddress }
                phase = .approving(baseURL)
                let approved = try await withThrowingTaskGroup(of: (token: String, user: AuthUser?)?.self) { group in
                    let pollWait = self.wait
                    group.addTask { try await client.waitForApproval(start, sleep: pollWait) }
                    if showsPage {
                        let unfinished = SignInUnfinished(device: ThisDevice.name)
                        group.addTask {
                            var pageSignedIn = false
                            do {
                                try await approval.present(signInURL)
                                pageSignedIn = true
                            } catch is CancellationError {
                                throw CancellationError()
                            } catch {
                                // Closed the sheet: perhaps after approving.
                            }
                            // Back from the sheet: give the next poll a moment
                            // to see the approval, then stop waiting.
                            try await pollWait(.seconds(max(start.pollIntervalSeconds, 1) * 2 + 1))
                            if pageSignedIn { throw unfinished }
                            throw CancellationError()
                        }
                    }
                    defer { group.cancelAll() }
                    while let next = try await group.next() {
                        if let next { return next }
                    }
                    throw CancellationError()
                }
                try await finishSigningIn(client, approved)
            } catch is CancellationError {
                if case .approving = phase { phase = .signIn(baseURL) }
            } catch {
                phase = .signIn(baseURL)
                message = error.localizedDescription
            }
        }
    }

    /// Signs this device in from the person's iPhone: Churn makes a code, and
    /// asks their phones to sign it in (an alert, where Churn can send one).
    /// The code shows here until a phone allows it, so the person can check
    /// the two match. A phone that gets no alert finds it when its app opens.
    func signInFromPhone() {
        guard case let .signIn(baseURL) = phase else { return }
        message = nil
        pairingTask?.cancel()
        pairingTask = Task {
            let client = ChurnClient(baseURL: baseURL, transport: transport)
            do {
                let start = try await client.startPairing(deviceName: String(localized: "Churn on \(ThisDevice.name)"),
                                                          kind: Self.deviceKind, askPhones: true)
                try Task.checkCancellation()
                phase = .waitingForPhone(baseURL, code: start.code)
                let approved = try await client.waitForApproval(start, sleep: wait)
                try await finishSigningIn(client, approved)
            } catch where Task.isCancelled || error is CancellationError {
                // Cancel, another address or a passkey sign-in stopped it and
                // set the phase already; a newer sign-in may be under way.
            } catch ChurnError.pairingDenied {
                phase = .signIn(baseURL)
                message = String(localized: "Your iPhone didn't allow this \(ThisDevice.name).")
            } catch {
                phase = .signIn(baseURL)
                message = error.localizedDescription
            }
        }
    }

    /// Stops waiting for the iPhone. The code expires by itself on Churn.
    func stopWaitingForPhone() {
        guard case let .waitingForPhone(baseURL, _) = phase else { return }
        pairingTask?.cancel()
        pairingTask = nil
        phase = .signIn(baseURL)
    }

    /// Approved: saves the sign-in and opens the library.
    private func finishSigningIn(_ client: ChurnClient, _ approved: (token: String, user: AuthUser?)) async throws {
        // Abandoned (another address chosen) as the approval came in:
        // don't sign in behind the person's back.
        try Task.checkCancellation()
        let baseURL = client.baseURL
        let signedIn = client.signedIn(with: approved.token)
        var user = approved.user
        if user == nil { user = try await signedIn.session().user }
        var household = Household(baseURL: baseURL)
        let userId = user?.id ?? UUID().uuidString
        household.add(PairedPerson(userId: userId, name: user?.name ?? "", token: approved.token))
        personId = userId
        if !demo { try store.save(household) }
        server.remember(baseURL.absoluteString)
        self.user = user
        await open(signedIn, checking: false)
    }

    /// - Parameter checking: ask Churn whether the saved token still works.
    private func open(_ client: ChurnClient, checking: Bool) async {
        if checking {
            do {
                let session = try await client.session()
                guard session.authenticated else { throw ChurnError.http(status: 401, code: nil, message: nil) }
                user = session.user
            } catch let error as ChurnError where error.isUnauthorized {
                store.delete()
                message = String(localized: "This \(ThisDevice.name) was signed out of Churn. Sign in again.")
                phase = .signIn(client.baseURL)
                return
            } catch {
                // Offline: keep the sign-in and show what there is.
            }
        }
        self.client = client
        // Churn updates the Live Activity by push between the app's own looks.
        activity.tokenChanged = { token in
            let bundleId = Bundle.main.bundleIdentifier ?? "org.example.churn"
            _ = try? await client.registerLiveActivity(
                LiveActivityRegistration(token: token, environment: .thisBuild, bundleId: bundleId))
        }
        // Register for VPN alerts. Only phones also get TV sign-in prompts.
        needsPushRegistration = true
        let generation = signOuts
        push.tokenChanged = { [weak self] token in
            guard let self, generation == self.signOuts else { return }
            self.needsPushRegistration = true
            let bundleId = Bundle.main.bundleIdentifier ?? "org.example.churn"
            let registration = PushRegistration(token: token, environment: .thisBuild, bundleId: bundleId)
            guard (try? await client.registerSignInAlerts(registration)) == true else { return }
            guard generation == self.signOuts else { return }
            self.needsPushRegistration = false
            await self.notices.askIfNeeded()
        }
        // Posters come from Churn, which wants the device token; AsyncImage
        // can't send a header, so the token goes as Churn's session cookie.
        if let cookie = client.sessionCookie { cookies.setCookie(cookie) }
        loadArrivals()
        phase = .ready
        if !demo {
            push.register()
            nearby.start()
        }
        let signedOutBefore = signOuts
        await refresh()
        // Signed out while that look ran: what waits now is for the next sign-in.
        guard signOuts == signedOutBefore else { return }
        libraryLoaded = true
        let waiting = whenReady
        whenReady = []
        waiting.forEach { $0() }
    }

    /// Does it now if the library is loaded, or once it is: Siri, Spotlight,
    /// Handoff and links on a cold launch arrive before the first look.
    func onceReady(_ action: @escaping @MainActor () -> Void) {
        if phase == .ready, libraryLoaded { action() } else { whenReady.append(action) }
    }

    func signOut() {
        // Churn stops pushing to this device's Live Activity; asked before
        // the sign-in is cleared below.
        if let client {
            Task {
                try? await client.unregisterLiveActivity()
                try? await client.unregisterSignInAlerts()
            }
        }
        push.tokenChanged = { _ in }
        nearby.stop()
        nearbyCodes = []
        Task { await offline.removeAll() }
        store.delete()
        if let cookie = client?.sessionCookie { cookies.deleteCookie(cookie) }
        client = nil
        user = nil
        waitingDevice = nil
        answeredDevices = []
        library = []
        continueWatching = []
        playing = nil
        arrivals = ArrivalList()
        hidden = []
        favourites = []
        notices.clear()
        notices.scheduleCheck(waiting: false)
        Task { await activity.endAll() }
        if let spotlight { Task { await spotlight.removeAll() } }
        widgetsTask?.cancel()
        if let widgets {
            widgets.clear()
            reloadWidgets()
        }
        downloads = Downloads()
        requested = nil
        downloadsKnown = false
        personId = nil
        destination = nil
        whenReady = []
        libraryLoaded = false
        signOuts += 1
        continueWatchingKnown = false
        phase = demo ? .signIn(Demo.baseURL) : .address
    }

    // MARK: The library and On its way

    func refresh() async {
        guard let client else { return }
        // First, where anything watched offline stopped, so Continue
        // Watching (here and on the TV) includes it.
        await sendOfflinePositions(client)
        async let libraryResponse = try? client.library()
        async let resumeItems = try? client.continueWatching().items
        let response = await libraryResponse
        let items = response?.items
        reachable = items != nil
        if let items {
            library = items
            await spotlight?.update(items)
        }
        if let items = await resumeItems {
            continueWatching = items
            continueWatchingKnown = true
        }
        // Opened offline or in the background: learn who is signed in once Churn answers.
        if user == nil, items != nil, let session = try? await client.session(), session.authenticated {
            user = session.user
        }
        let requests = try? await client.requested()
        if let requests { requested = requests }
        lastLibraryCheck = .now
        syncWithChurn(refreshedLibrary: response?.state == .ok && requests != nil)
        // Until Churn's downloads are known, a title still downloading would
        // look arrived; wait for them.
        let new = downloadsKnown
            ? arrivals.arrived({ library.item(for: $0) != nil && downloads.download(for: $0) == nil }, at: .now)
            : []
        arrivals.prune(at: .now)
        saveArrivals()
        await notices.post(new) { image($0) }
        await updateActivity()
    }

    /// The Lock Screen and Dynamic Island's On Its Way.
    func updateActivity() async {
        let moving = OnItsWaySummary.make(arrivals.items, status: { status(of: $0) }, now: .now)
        let arrived = OnItsWaySummary.arrived(arrivals.items)
        await activity.show(moving, arrived: arrived)
        updateWidgets(onItsWay: moving ?? arrived)
    }

    /// Saves Continue Watching (with Ready to Watch first) and On Its Way for
    /// the Home Screen widgets, with the artwork, and asks WidgetKit to redraw
    /// them if anything changed: it limits how often a widget redraws.
    private func updateWidgets(onItsWay: OnItsWaySummary?) {
        // Offline, or not asked yet: keep what the widgets show.
        guard let widgets, let client, continueWatchingKnown else { return }
        var shelf = TopShelfSnapshot(continueWatching) { season, episode in
            String(localized: "S\(season), E\(episode)", comment: "Season and episode number, e.g. S29, E4")
        }
        shelf.ready = arrivals.unseenReady.compactMap { library.item(for: $0) }
            .prefix(TopShelfSnapshot.rowLimit).map(TopShelfSnapshot.readyEntry)
        let transport = transport
        let reload = reloadWidgets
        let signedOutBefore = signOuts
        widgetsTask?.cancel()
        widgetsTask = Task { [weak self] in
            // Artwork first, so a widget never points at a file that isn't
            // there yet. A widget shows at most a few titles.
            for entry in shelf.entries.prefix(Self.widgetArtwork) where !widgets.hasImage(for: entry) {
                let kind = ChurnClient.ImageKind(rawValue: entry.imageKind) ?? .primary
                let url = client.imageURL(itemId: entry.imageItemId, kind: kind, maxWidth: 800)
                guard let (data, response) = try? await transport.send(URLRequest(url: url)),
                      response.statusCode == 200 else { continue }
                try? widgets.saveImage(data, for: entry)
            }
            // Signed out meanwhile: the widgets were emptied and stay so.
            guard !Task.isCancelled, self?.signOuts == signedOutBefore else { return }
            guard widgets.load() != shelf || widgets.loadOnItsWay() != onItsWay else { return }
            if (try? widgets.save(shelf)) != nil, (try? widgets.saveOnItsWay(onItsWay)) != nil { reload() }
        }
    }

    /// How many titles' artwork the widgets keep: the large widget's most.
    static let widgetArtwork = 4

    /// A background refresh: signs back in from the saved sign-in if the app
    /// was launched for this, then looks once. Returns whether anything is
    /// still on its way.
    func checkInBackground() async -> Bool {
        if phase == .launching {
            guard !demo, let saved = store.load(), let person = saved.current else { return false }
            personId = person.userId
            await open(ChurnClient(baseURL: saved.baseURL, token: person.token, transport: transport), checking: false)
        }
        guard let client, phase == .ready else { return false }
        if let latest = try? await client.downloads() {
            _ = arrivals.observeDownloads(from: downloadsKnown ? downloads : nil, to: latest,
                                          at: .now, lastCheck: lastLibraryCheck)
            downloads = latest
            downloadsKnown = true
        }
        await refresh()
        // Before the system suspends the app again.
        await widgetsSaved()
        return activeCount > 0
    }

    /// Waits for the widgets' files to be written.
    func widgetsSaved() async { await widgetsTask?.value }

    /// The app came back to the front: reload if it has been a while, so
    /// what others added or watched elsewhere shows without a manual refresh.
    func becameActive() async {
        guard phase == .ready else { return }
        if !demo && needsPushRegistration { push.register() }
        await checkWaitingDevices()
        guard Date.now.timeIntervalSince(lastLibraryCheck) > Self.reloadOnReturnAfter else { return }
        await refresh()
    }

    // MARK: Signing in a TV

    /// A phone or a computer: either may sign in a TV later.
    static var deviceKind: ChurnClient.DeviceKind {
        #if os(macOS)
        .computer
        #else
        .phone
        #endif
    }

    /// Asks Churn whether a device is waiting to be signed in, and offers the
    /// first one this person hasn't answered. An older Churn says nothing.
    func checkWaitingDevices() async {
        guard phase == .ready, !signingInDevice, let client, !demo else { return }
        guard let waiting = try? await client.waitingDevices() else { return }
        let unanswered = waiting.filter { !answeredDevices.contains($0.code) }
        // One already offered stays put while it waits; otherwise a TV in
        // the room comes before one elsewhere.
        if let current = waitingDevice, unanswered.contains(current) { return }
        let next = unanswered.first { nearbyCodes.contains($0.code) } ?? unanswered.first
        if next != waitingDevice { waitingDevice = next }
    }

    /// The TV showing this device's code is on this Wi-Fi.
    func isNearby(_ device: WaitingDevice) -> Bool { nearbyCodes.contains(device.code) }

    /// TVs on this Wi-Fi changed: one that just started showing a code is
    /// asked about at once.
    func heard(_ codes: Set<String>) {
        let new = codes.subtracting(nearbyCodes)
        nearbyCodes = codes
        guard !new.isEmpty else { return }
        Task { await checkWaitingDevices() }
    }

    /// Sign In: hides the prompt at once, then asks for Face ID, Touch ID or
    /// the passcode and signs the device in. A cancelled or failed check
    /// leaves it waiting, so it is offered again on the next look.
    @discardableResult
    func allow(_ device: WaitingDevice) -> Task<Void, Never> {
        guard let client, !signingInDevice else { return Task {} }
        signingInDevice = true
        if waitingDevice == device { waitingDevice = nil }
        let reason = String(localized: "Sign in \(device.deviceName) to Churn")
        return Task {
            defer { signingInDevice = false }
            guard await confirmOwner(reason) else { return }
            answeredDevices.insert(device.code)
            do {
                try await client.approveDevice(device)
            } catch {
                deviceProblem = Self.describe(error, signingIn: device.deviceName)
            }
        }
    }

    /// Sign In or Don't Allow, tapped on the alert. iOS had the phone
    /// unlocked first, which stands in for the app's Face ID check. The app
    /// may have been launched in the background for this, before it has
    /// opened anyone's library, so the saved sign-in is used directly.
    func answerFromAlert(_ device: WaitingDevice, allow: Bool) async {
        guard !demo else { return }
        let client = client ?? store.load().flatMap { saved in
            saved.current.map { ChurnClient(baseURL: saved.baseURL, token: $0.token, transport: transport) }
        }
        guard let client else { return }
        answeredDevices.insert(device.code)
        if waitingDevice?.code == device.code { waitingDevice = nil }
        do {
            if allow { try await client.approveDevice(device) } else { try await client.denyDevice(device) }
        } catch {
            // Shown the next time the app is opened.
            if allow { deviceProblem = Self.describe(error, signingIn: device.deviceName) }
        }
    }

    /// Not now: asks again only if the device starts over with a new code.
    func putOff(_ device: WaitingDevice) {
        answer(device)
    }

    /// Don't Allow: refuses the device, which shows that it wasn't allowed.
    @discardableResult
    func deny(_ device: WaitingDevice) -> Task<Void, Never> {
        answer(device)
        let client = client
        return Task { try? await client?.denyDevice(device) }
    }

    private func answer(_ device: WaitingDevice) {
        answeredDevices.insert(device.code)
        if waitingDevice == device { waitingDevice = nil }
    }

    private static func describe(_ error: any Error, signingIn name: String) -> String {
        if case let .http(status, _, _) = error as? ChurnError {
            if status == 409 { return String(localized: "\(name) was already answered, here or on another device.") }
            if status == 404 { return String(localized: "\(name) stopped waiting. Start again on it.") }
        }
        return String(localized: "Churn couldn't sign in \(name). Try again from it.")
    }

    func refreshDownloads() async {
        await checkWaitingDevices()
        guard let client, let latest = try? await client.downloads() else { return }
        let now = Date.now
        let due = arrivals.observeDownloads(from: downloadsKnown ? downloads : nil, to: latest,
                                            at: now, lastCheck: lastLibraryCheck)
        if latest != downloads { downloads = latest }
        downloadsKnown = true
        syncWithChurn()
        if due || now.timeIntervalSince(lastLibraryCheck) > Self.libraryMaxAge {
            lastLibraryCheck = now
            await refresh()
        } else {
            await updateActivity()
        }
    }

    private func syncWithChurn(refreshedLibrary: Bool = false) {
        guard let requested, downloadsKnown else { return }
        if arrivals.sync(requested: requested, downloads: downloads.items, at: .now,
                         refreshedLibrary: refreshedLibrary, inLibrary: { library.item(for: $0) != nil }) {
            saveArrivals()
        }
    }

    func status(of arrival: Arrival) -> Arrival.Status {
        arrival.status(step: fetchSteps[arrival.key], download: downloads.download(for: arrival),
                       inLibrary: library.item(for: arrival) != nil)
    }

    /// What a search result has got to: asked for here, or downloading in Churn.
    func status(of result: SearchResult) -> Arrival.Status? {
        if let arrival = arrivals[result.key] { return status(of: arrival) }
        guard let download = downloads.download(for: result) else { return nil }
        return Arrival(result, at: .now).status(step: nil, download: download, inLibrary: false)
    }

    /// Nobody has asked for it, or a movie was asked for and never
    /// downloaded, or the last try didn't work.
    func canGet(_ result: SearchResult) -> Bool {
        if let status = status(of: result) { return status.canRetry }
        if result.canRequest { return true }
        return result.kind == .movie && result.inLibrary == true && result.available != true && result.tmdbId != nil
    }

    /// Movies marked Not interested since signing in, hidden from every row at once.
    private(set) var hidden: Set<String> = []
    /// Movies favourited since signing in.
    private(set) var favourites: Set<String> = []

    /// Not interested: Churn stops suggesting it, for the whole household.
    func hide(_ movie: SearchResult) async {
        guard let client else { return }
        hidden.insert(movie.key)
        guard !demo else { return }
        do { try await client.hide(movie) } catch { hidden.remove(movie.key) }
    }

    /// A favourite steers this person's recommendations towards films like it.
    func favourite(_ movie: SearchResult) async {
        guard let client else { return }
        favourites.insert(movie.key)
        guard !demo else { return }
        do { try await client.favourite(movie) } catch { favourites.remove(movie.key) }
    }

    /// Titles still on their way, for the tab's badge.
    var activeCount: Int { arrivals.items.filter { $0.readyAt == nil }.count }

    /// Automatic follows the requesting display, even on a phone. A household
    /// that watches on a different display can prefer 4K on all devices.
    static func supports4K(pixels: CGSize) -> Bool {
        max(pixels.width, pixels.height) >= 3840 && min(pixels.width, pixels.height) >= 2160
    }

    private var display4K: Bool {
        #if os(macOS)
        guard let screen = NSScreen.main else { return false }
        return Self.supports4K(pixels: screen.frame.size.applying(CGAffineTransform(scaleX: screen.backingScaleFactor, y: screen.backingScaleFactor)))
        #else
        return UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.screen }
            .contains { Self.supports4K(pixels: $0.nativeBounds.size) }
        #endif
    }

    /// One tap, as on the TV: a movie is added and the preferred copy starts downloading; a show is added, and its
    /// seasons are chosen on the web.
    func get(_ result: SearchResult, quality: DownloadQuality? = nil) async {
        guard let client, fetchSteps[result.key] == nil else { return }
        let key = result.key
        arrivals.add(result, at: .now)
        saveArrivals()
        fetchSteps[key] = .requesting
        // Asked here, where the reason is plain: it will say when this arrives.
        Task { await notices.askIfNeeded() }
        do {
            if result.kind == .series {
                _ = try await client.requestTitle(result)
            } else {
                let fetcher = demo
                    ? MovieFetcher(client: client, screen4K: display4K, sleep: { _ in try await Task.sleep(for: .milliseconds(600)) })
                    : MovieFetcher(client: client, screen4K: display4K)
                let outcome = try await fetcher.fetch(result, quality: quality) { step in await self.setStep(step, for: key) }
                switch outcome {
                case let .started(movieId):
                    arrivals.update(key) {
                        $0.started = true
                        $0.arrId = movieId
                    }
                case let .noCopy(_, detail): arrivals.update(key) { $0.problem = .noCopy(detail) }
                }
            }
        } catch {
            arrivals.update(key) { $0.problem = .failed(error.localizedDescription) }
        }
        fetchSteps[key] = nil
        saveArrivals()
        await refreshDownloads()
        await updateActivity()
    }

    private func setStep(_ step: FetchStep, for key: String) { fetchSteps[key] = step }

    /// A show's page: its seasons and episodes, and getting them. Anything
    /// started shows in On Its Way at once.
    func showGetting(_ source: ShowGetting.Source) -> ShowGetting? {
        guard let client else { return nil }
        let fetcher = demo
            ? ShowFetcher(client: client, screen4K: display4K, sleep: { _ in try await Task.sleep(for: .milliseconds(600)) })
            : ShowFetcher(client: client, screen4K: display4K)
        return ShowGetting(source: source, client: client, screen4K: display4K, fetcher: fetcher, started: { [weak self] in
            await self?.refreshDownloads()
            await self?.updateActivity()
        })
    }

    func image(_ path: String?) -> URL? { path.flatMap { client?.resolve($0) } }

    func image(_ itemId: String, _ kind: ChurnClient.ImageKind = .primary, width: Int) -> URL? {
        #if DEBUG
        // The demo's titles have their real artwork, straight from TMDB and TheTVDB.
        if let demo = transport as? DemoServer, demo.artwork { return demo.artworkURL(itemId: itemId, kind: kind) }
        #endif
        return client?.imageURL(itemId: itemId, kind: kind, maxWidth: width)
    }

    // MARK: Watching

    private func sendOfflinePositions(_ client: ChurnClient) async {
        for title in offline.shelf.unsent {
            guard (try? await client.report(itemId: title.id, .stop, title.stopReport)) != nil else { return }
            offline.played(title.id, positionTicks: title.positionTicks, sent: true)
        }
    }

    /// Saves a movie or episode on this iPhone.
    func download(_ itemId: String, seriesId: String?) {
        guard let client else { return }
        Task { await offline.download(itemId, seriesId: seriesId, client: client) }
    }

    func play(_ request: PlayRequest) { playing = request }

    /// A movie (or episode) part-watched, to offer Resume.
    func resumeItem(for itemId: String) -> ContinueWatchingItem? {
        continueWatching.first { $0.id == itemId && $0.upNext != true && $0.positionTicks > 0 }
    }

    /// The episode to offer for a show: the one in progress or up next.
    func resumeItem(forSeries seriesId: String) -> ContinueWatchingItem? {
        continueWatching.first { $0.seriesId == seriesId }
    }

    // MARK: Saved per person

    private var arrivalsKey: String? { (personId ?? user?.id).map { "arrivals.\($0)" } }

    private func loadArrivals() {
        guard !demo, let arrivalsKey, let data = defaults.data(forKey: arrivalsKey),
              let saved = try? JSONDecoder().decode(ArrivalList.self, from: data) else { return }
        arrivals = saved
    }

    private func saveArrivals() {
        guard !demo, let arrivalsKey, let data = try? JSONEncoder().encode(arrivals) else { return }
        defaults.set(data, forKey: arrivalsKey)
    }
}
