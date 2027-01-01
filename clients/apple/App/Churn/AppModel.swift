import ChurnAPI
import Foundation
import Observation
import SwiftUI
import TVServices
import UIKit

/// What to play, and from where: `startSeconds` nil resumes, 0 starts over.
struct PlayRequest: Identifiable, Hashable {
    let itemId: String
    let title: String
    var startSeconds: Double?
    var id: String { itemId }
}

@MainActor @Observable
final class AppModel {
    enum Phase: Equatable {
        case launching
        case connect
        case pairing(code: String, approveURL: URL?)
        /// Several people are paired and nobody is chosen yet.
        case choosing
        case ready
    }

    var phase: Phase = .launching
    var address: String
    var message: String?
    /// Looking for Churn on its own, before anyone types an address.
    private(set) var discovering = false
    private(set) var client: ChurnClient?
    private(set) var user: AuthUser?

    // The filtered lists are stored, not computed, so views that show them
    // don't refilter the library each time they redraw.
    var library: [LibraryItem] = [] {
        didSet {
            movies = library.filter { $0.type == .movie }
            shows = library.filter { $0.type == .series }
        }
    }
    private(set) var movies: [LibraryItem] = []
    private(set) var shows: [LibraryItem] = []

    var continueWatching: [ContinueWatchingItem] = [] {
        didSet {
            inProgress = continueWatching.filter { $0.upNext != true }
            upNext = continueWatching.filter { $0.upNext == true }
        }
    }
    private(set) var inProgress: [ContinueWatchingItem] = []
    private(set) var upNext: [ContinueWatchingItem] = []
    /// The QR code for the approval page, made once when pairing starts.
    private(set) var pairingQR: UIImage?
    var libraryProblem: String?
    var playing: PlayRequest?
    /// Home's Resume takes focus once, at launch; later visits to Home leave
    /// focus where the viewer put it.
    @ObservationIgnored var launchFocusGiven = false

    private let store: any PairingStore
    private let homeCache: HomeCache
    /// How the app reaches Churn: the network, or in a Debug build launched
    /// with CHURN_DEMO=1, a made-up Churn in memory that pairs at once, so
    /// the UI tests and the simulator need no real server.
    private let transport: any HTTPTransport
    private let defaults: UserDefaults
    private let cookies: any CookieJar
    private let topShelf: TopShelfStore?
    private let reloadTopShelf: () -> Void
    private let builtInAddress: String?
    /// The address found or typed, here and on the person's other devices.
    @ObservationIgnored private let server: ServerMemory
    private let screen4K: () -> Bool
    private let demo: Bool
    /// How long to wait between asks whether a pairing was approved.
    @ObservationIgnored private let wait: @Sendable (Duration) async throws -> Void
    @ObservationIgnored private let nearby: any NearbyAnnouncing

    init(services: AppServices = .live()) {
        store = services.store
        homeCache = services.homeCache
        transport = services.transport
        defaults = services.defaults
        cookies = services.cookies
        topShelf = services.topShelf
        reloadTopShelf = services.reloadTopShelf
        builtInAddress = services.builtInServer
        screen4K = services.screen4K
        demo = services.demo
        wait = services.wait
        nearby = services.nearby
        demoArrivals = services.demoArrivals
        server = ServerMemory(defaults: services.defaults, cloud: services.cloud)
        address = server.saved ?? ""
    }
    private var pairingTask: Task<Void, Never>?
    private var discoveryTask: Task<Void, Never>?

    // MARK: Signing in

    /// Everyone paired on this Apple TV. Nil until someone pairs.
    private(set) var household: Household?
    /// The tab showing. Choosing someone else to watch goes back to Home.
    var tab: AppTab = .home

    /// Who is watching, if anyone is chosen.
    var watching: PairedPerson? { household?.current }

    func start() async {
        if demo {
            // Every demo launch starts unpaired and pairs with the demo Churn,
            // once: a re-run of the root task must not wipe a paired demo.
            guard phase == .launching else { return }
            store.delete()
            homeCache.clear()
            startPairing(Demo.baseURL)
            return
        }
        guard let saved = store.load(), !saved.people.isEmpty else {
            phase = .connect
            discover()
            return
        }
        household = saved
        guard let person = saved.current else {
            phase = .choosing
            return
        }
        await signIn(as: person)
    }

    /// Who's watching: sign in as someone already paired on this Apple TV.
    func choose(_ person: PairedPerson) async {
        guard var household else { return }
        household.choose(person.id)
        self.household = household
        try? store.save(household)
        clearSession()
        tab = .home
        phase = .launching
        await signIn(as: person)
    }

    /// Finds Churn without typing: the address used before, the one built
    /// in, then `churn` on the tailnet. Found, it goes straight to the code.
    private func discover() {
        let candidates = ServerDiscovery.candidates(saved: server.saved,
                                                    builtIn: builtInAddress)
        search(candidates, quietly: true)
    }

    /// Stops looking, so the address can be typed.
    func stopDiscovering() {
        discoveryTask?.cancel()
        discoveryTask = nil
        discovering = false
    }

    /// Checks the address is a Churn this app can use, then shows a code to
    /// approve. A bare name such as `churn` is tried over https and http.
    func connect() {
        message = nil
        let candidates = ServerDiscovery.typed(address)
        guard !candidates.isEmpty else {
            message = ChurnError.invalidAddress.localizedDescription
            return
        }
        search(candidates, quietly: false)
    }

    private func search(_ candidates: [URL], quietly: Bool) {
        discoveryTask?.cancel()
        discovering = true
        discoveryTask = Task {
            let found = await ServerDiscovery(transport: transport).find(candidates)
            guard !Task.isCancelled else { return }
            discovering = false
            guard let found else {
                // Typed: pair with it anyway, so the error says what went wrong.
                if !quietly, let first = candidates.first { startPairing(first) }
                return
            }
            address = found.absoluteString
            server.remember(address)
            #if DEBUG
            // The intro preview shows what it found and pairs nothing.
            if IntroPlayer.preview { return }
            #endif
            startPairing(found)
        }
    }

    /// Someone else pairs this Apple TV from their own phone, as themselves.
    func addPerson() {
        guard let household else { return }
        message = nil
        startPairing(household.baseURL)
    }

    func cancelPairing() {
        pairingTask?.cancel()
        pairingTask = nil
        nearby.stop()
        pairingQR = nil
        phase = restingPhase
    }

    /// Takes whoever is watching off this Apple TV.
    func signOut() {
        guard let person = watching else { return forgetEveryone(saying: nil) }
        unpair(person.id, saying: nil)
    }

    /// Where to go when pairing stops: back to Churn if someone is signed in,
    /// to Who's watching if people are paired, else to the address.
    private var restingPhase: Phase {
        if client != nil { return .ready }
        return household?.people.isEmpty == false ? .choosing : .connect
    }

    private func startPairing(_ baseURL: URL) {
        pairingTask?.cancel()
        pairingTask = Task {
            let client = ChurnClient(baseURL: baseURL, transport: transport)
            do {
                try Compatibility.check(try await client.meta())
                let start = try await client.startPairing(deviceName: UIDevice.current.name, kind: .tv)
                let approveURL = client.approveURL(start)
                pairingQR = approveURL.flatMap { QRCode.image(for: $0.absoluteString) }
                phase = .pairing(code: start.code, approveURL: approveURL)
                // An iPhone or Mac in the room offers to sign it in first.
                nearby.announce(code: start.code, name: UIDevice.current.name)
                let approved = try await client.waitForApproval(start, sleep: wait)
                nearby.stop()
                let signedIn = client.signedIn(with: approved.token)
                var user = approved.user
                if user == nil { user = try await signedIn.session().user }
                var home = household.flatMap { $0.baseURL == baseURL ? $0 : nil } ?? Household(baseURL: baseURL)
                home.add(PairedPerson(userId: user?.id ?? UUID().uuidString, name: user?.name ?? "", token: approved.token))
                try store.save(home)
                household = home
                clearSession()
                tab = .home
                await open(signedIn, user: user)
            } catch is CancellationError {
                return
            } catch {
                nearby.stop()
                pairingQR = nil
                phase = restingPhase
                message = error.localizedDescription
            }
        }
    }

    private func signIn(as person: PairedPerson) async {
        guard let household else { return }
        let client = ChurnClient(baseURL: household.baseURL, token: person.token, transport: transport)
        if let snapshot = homeCache.load(for: person.userId) {
            // Show Home as it was last time, at once. Home refreshes itself as it
            // appears, which also catches a token Churn no longer accepts.
            library = snapshot.library
            continueWatching = snapshot.continueWatching
            await open(client, user: nil, refreshing: false)
            guard let user = try? await client.session().user, self.client == client else { return }
            self.user = user
            remember(user, for: person)
            return
        }
        do {
            let session = try await client.session()
            guard session.authenticated, let user = session.user else {
                throw ChurnError.http(status: 401, code: nil, message: nil)
            }
            remember(user, for: person)
            await open(client, user: user)
        } catch let error as ChurnError where error.isUnauthorized {
            unpair(person.id, saying: Self.unpairedMessage(person.name))
        } catch {
            // Offline or the server is down: keep the pairing and try the library anyway.
            await open(client, user: nil)
        }
    }

    /// Churn's name or id for someone changed since they paired: keep the new one.
    private func remember(_ user: AuthUser, for person: PairedPerson) {
        guard user.id != person.userId || user.name != person.name else { return }
        household?.identify(token: person.token, as: user)
        if let household { try? store.save(household) }
    }

    /// - Parameter refreshing: load before showing Home, so Resume is there to
    ///   take the focus; false when Home already has what it showed last time.
    private func open(_ client: ChurnClient, user: AuthUser?, refreshing: Bool = true) async {
        pairingQR = nil
        self.client = client
        self.user = user
        launchFocusGiven = false
        // AVPlayer can't send an Authorization header, so media requests are
        // signed in with Churn's session cookie instead. One cookie at a time:
        // it replaces the last person's.
        if let cookie = client.sessionCookie { cookies.setCookie(cookie) }
        loadArrivals()
        if refreshing { await refresh() } else { checkArrivals() }
        if self.client != nil {
            phase = .ready
            if let link = pendingLink {
                pendingLink = nil
                open(link)
            }
            if let spoken = pendingSpoken {
                pendingSpoken = nil
                playSpoken(spoken.term, kind: spoken.kind)
            }
            if let term = pendingSearch {
                pendingSearch = nil
                showSearch(term)
            }
        }
    }

    private static func unpairedMessage(_ name: String) -> String {
        name.isEmpty ? String(localized: "This Apple TV was unpaired. Pair it again.")
            : String(localized: "\(name) was unpaired from this Apple TV. Pair again from their phone.")
    }

    /// Removes someone from this Apple TV. Their token stays on Churn's list
    /// of paired devices until it is removed there.
    private func unpair(_ id: String, saying text: String?) {
        homeCache.remove(for: id)
        guard var household else { return forgetEveryone(saying: text) }
        household.remove(id)
        guard !household.people.isEmpty else { return forgetEveryone(saying: text) }
        self.household = household
        try? store.save(household)
        clearSession()
        message = text
        if let next = household.current {
            phase = .launching
            Task { await signIn(as: next) }
        } else {
            phase = .choosing
        }
    }

    private func forgetEveryone(saying text: String?) {
        store.delete()
        homeCache.clear()
        topShelf?.clear()
        reloadTopShelf()
        clearSession()
        household = nil
        message = text
        phase = .connect
    }

    private func clearSession() {
        if let client, let saved = cookies.cookies(for: client.baseURL) {
            saved.filter { $0.name == "churn_session" }.forEach(cookies.deleteCookie)
        }
        client = nil
        user = nil
        library = []
        continueWatching = []
        libraryProblem = nil
        playing = nil
        arrivals = ArrivalList()
        fetchSteps = [:]
        justArrived = nil
        downloads = Downloads()
        downloadsKnown = false
        lastRequested = nil
        hidden = []
        favourites = []
        homePath = NavigationPath()
        searchText = ""
    }

    // MARK: Library

    func refresh() async {
        guard let client else { return }
        do {
            async let libraryResponse = client.library()
            async let resumeResponse = client.continueWatching()
            let (lib, resume) = try await (libraryResponse, resumeResponse)
            library = lib.items
            continueWatching = resume.items
            if demoArrivals { seedDemoArrivals() } else {
                let requested = try? await client.requested()
                if let requested { lastRequested = requested }
                syncWithChurn(refreshedLibrary: lib.state == .ok && requested != nil)
                checkArrivals()
            }
            updateTopShelf(resume.items)
            if lib.state == .ok, let person = watching {
                try? homeCache.save(HomeSnapshot(library: lib.items, continueWatching: resume.items), for: person.userId)
            }
            libraryProblem = lib.state == .ok ? nil
                : (lib.detail ?? String(localized: "Churn can't read the library (\(lib.state.rawValue))."))
        } catch let error as ChurnError where error.isUnauthorized {
            if let person = watching { unpair(person.id, saying: Self.unpairedMessage(person.name)) }
            else { forgetEveryone(saying: Self.unpairedMessage("")) }
        } catch {
            libraryProblem = error.localizedDescription
        }
    }

    /// The saved position of a movie or episode, if it is in Continue watching.
    func resumeItem(for itemId: String) -> ContinueWatchingItem? {
        continueWatching.first { $0.id == itemId && $0.upNext != true && $0.positionTicks > 0 }
    }

    /// The episode to offer for a show: the one in progress or up next.
    func resumeItem(forSeries seriesId: String) -> ContinueWatchingItem? {
        continueWatching.first { $0.seriesId == seriesId }
    }

    func play(_ request: PlayRequest) {
        playing = request
        if let item = library.first(where: { $0.id == request.itemId }) { markSeen(item) }
    }

    // MARK: Top Shelf and links

    /// The Home tab's pages, so a link from the Top Shelf can open one.
    var homePath = NavigationPath()
    /// A link that arrived before anyone was signed in; opened once someone is.
    @ObservationIgnored private var pendingLink: DeepLink?
    @ObservationIgnored private var topShelfTask: Task<Void, Never>?

    /// A `churn://` link from the Top Shelf.
    func open(_ link: DeepLink) {
        guard phase == .ready else {
            pendingLink = link
            return
        }
        switch link {
        case .play(let id):
            if let show = library.first(where: { $0.id == id && $0.type == .series }) { return showPage(show) }
            let title = continueWatching.first { $0.id == id }?.episodeTitle
                ?? continueWatching.first { $0.id == id }?.title
                ?? library.first { $0.id == id }?.name ?? ""
            play(PlayRequest(itemId: id, title: title))
        case .title(let id):
            guard let item = library.first(where: { $0.id == id }) else { return }
            showPage(item)
        }
    }

    private func showPage(_ item: LibraryItem) {
        playing = nil
        tab = .home
        homePath = NavigationPath([item])
    }

    // MARK: Siri

    /// What Search shows; Siri fills it in when it can't find what was asked for.
    var searchText = ""
    /// A Siri request that arrived before anyone was signed in.
    @ObservationIgnored private var pendingSpoken: (term: String, kind: LibraryItem.Kind?)?

    /// Opens Search, filled in with `term` when there is one
    /// ("Search Churn for Paddington", or the Find something new card).
    func showSearch(_ term: String? = nil) {
        guard phase == .ready else {
            if let term { pendingSearch = term }
            return
        }
        playing = nil
        searchText = term ?? ""
        tab = .search
    }

    /// A Siri search that arrived before anyone was signed in.
    @ObservationIgnored private var pendingSearch: String?

    /// "Play South Park in Churn": a movie plays from where it was left, a show
    /// from its episode in progress or up next, or opens its page when there
    /// is none. Nothing in the library by that name opens Search with it.
    func playSpoken(_ term: String, kind: LibraryItem.Kind? = nil) {
        guard phase == .ready else {
            pendingSpoken = (term, kind)
            return
        }
        guard let item = SpokenTitle.match(term, in: library, kind: kind) else {
            playing = nil
            searchText = term
            tab = .search
            return
        }
        switch item.type {
        case .movie:
            play(PlayRequest(itemId: item.id, title: item.name))
        case .series:
            if let episode = resumeItem(forSeries: item.id) {
                play(PlayRequest(itemId: episode.id, title: episode.episodeTitle ?? episode.title))
            } else {
                showPage(item)
            }
        }
    }

    /// Saves Continue watching for the Top Shelf, with its artwork, then asks
    /// the system to redraw it.
    private func updateTopShelf(_ items: [ContinueWatchingItem]) {
        guard let shelf = topShelf, let client else { return }
        var snapshot = TopShelfSnapshot(items) { season, episode in
            String(localized: "S\(season), E\(episode)", comment: "Season and episode number, e.g. S29, E4")
        }
        snapshot.ready = arrivals.unseenReady.compactMap { library.item(for: $0) }
            .prefix(TopShelfSnapshot.rowLimit).map(TopShelfSnapshot.readyEntry)
        topShelfTask?.cancel()
        topShelfTask = Task {
            // Artwork first, so the shelf never points at a file that isn't there yet.
            for entry in snapshot.entries where !shelf.hasImage(for: entry) {
                let kind = ChurnClient.ImageKind(rawValue: entry.imageKind) ?? .primary
                let url = client.imageURL(itemId: entry.imageItemId, kind: kind, maxWidth: 1000)
                guard let (data, response) = try? await transport.send(URLRequest(url: url)),
                      response.statusCode == 200 else { continue }
                try? shelf.saveImage(data, for: entry)
            }
            guard !Task.isCancelled else { return }
            if (try? shelf.save(snapshot)) != nil {
                reloadTopShelf()
            }
        }
    }

    // MARK: Getting titles

    /// What the person watching asked for on this Apple TV, until they watch
    /// it (the On its way row on Home).
    private(set) var arrivals = ArrivalList()
    /// What the app is doing for a title right now, by search key.
    private(set) var fetchSteps: [String: FetchStep] = [:]
    /// Something that has just become ready to play, for the banner.
    var justArrived: Arrival?
    @ObservationIgnored private var lastArrivalCheck = Date.distantPast

    private var arrivalsKey: String? { watching.map { "arrivals.\($0.userId)" } }

    private func loadArrivals() {
        guard let key = arrivalsKey, let data = defaults.data(forKey: key),
              let saved = try? JSONDecoder().decode(ArrivalList.self, from: data) else {
            arrivals = ArrivalList()
            return
        }
        arrivals = saved
    }

    private func saveArrivals() {
        guard !demoArrivals, let key = arrivalsKey, let data = try? JSONEncoder().encode(arrivals) else { return }
        defaults.set(data, forKey: key)
    }

    /// Where something asked for has got to.
    func status(of arrival: Arrival) -> Arrival.Status {
        arrival.status(step: fetchSteps[arrival.key], download: downloads.download(for: arrival),
                       inLibrary: library.item(for: arrival) != nil)
    }

    /// The On its way entry for a search result, if this person asked for it here.
    func arrival(for result: SearchResult) -> Arrival? { arrivals[result.key] }

    /// One press. A movie is added to Churn and its download started, with
    /// the release the web's Download button would pick; a show is added, and
    /// its seasons are picked on the web.
    func get(_ result: SearchResult, quality: DownloadQuality? = nil) async {
        guard let client, fetchSteps[result.key] == nil else { return }
        let key = result.key
        arrivals.add(result, at: .now)
        saveArrivals()
        fetchSteps[key] = .requesting
        do {
            if result.kind == .series {
                _ = try await client.requestTitle(result)
            } else {
                let outcome = try await MovieFetcher(client: client, screen4K: screen4K()).fetch(result, quality: quality) { step in
                    await self.setStep(step, for: key)
                }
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
    }

    private func setStep(_ step: FetchStep, for key: String) { fetchSteps[key] = step }

    /// A show's page: its seasons and episodes, and getting them for this TV.
    func showGetting(_ source: ShowGetting.Source) -> ShowGetting? {
        guard let client else { return nil }
        let fetcher = demo
            ? ShowFetcher(client: client, screen4K: screen4K(), sleep: { _ in try await Task.sleep(for: .milliseconds(600)) })
            : ShowFetcher(client: client, screen4K: screen4K())
        return ShowGetting(source: source, client: client, screen4K: screen4K(), fetcher: fetcher,
                           started: { [weak self] in await self?.refreshDownloads() })
    }

    /// Debug builds launched with CHURN_DEMO_ARRIVALS=1 fill On its way with
    /// made-up entries in every state, from the library's own posters, and
    /// save, request and download nothing.
    @ObservationIgnored private let demoArrivals: Bool

    private func seedDemoArrivals() {
        let movies = library.filter { $0.type == .movie && $0.tmdbId != nil }
        guard demoArrivals, !movies.isEmpty else { return }
        func decode<T: Decodable>(_ value: [String: Any?]) -> T {
            try! JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: value.compactMapValues { $0 }))
        }
        func result(_ item: LibraryItem, id: Int) -> SearchResult {
            decode(["key": "movie:\(id)", "kind": "movie", "title": item.name, "year": item.year,
                    "imageUrl": item.imageUrl, "inLibrary": true, "tmdbId": id])
        }
        func download(_ id: Int, _ status: String, _ progress: Double, _ left: String?) -> Download {
            decode(["key": "d\(id)", "kind": "movie", "title": "", "tmdbId": id, "status": status,
                    "progress": progress, "timeLeft": left])
        }
        var list = ArrivalList()
        list.add(result(movies[0], id: movies[0].tmdbId!), at: .now)  // in the library: ready
        for i in 0..<5 { list.add(result(movies[(i + 1) % movies.count], id: 900_000 + i), at: .now) }
        list.update("movie:900004") { $0.problem = .noCopy(nil) }
        arrivals = list
        fetchSteps = ["movie:900003": .finding]
        downloads = Downloads([download(900_002, "downloading", 42, "00:12:30"),
                               download(900_001, "importing", 100, nil)])
        checkArrivals()
    }

    /// Opened or played: off the On its way row.
    func markSeen(_ item: LibraryItem) {
        guard let arrival = arrivals.items.first(where: { library.item(for: $0)?.id == item.id }),
              !arrival.seen else { return }
        arrivals.update(arrival.key) { $0.seen = true }
        if justArrived?.key == arrival.key { justArrived = nil }
        arrivals.prune(at: .now)
        saveArrivals()
        updateTopShelf(continueWatching)
    }

    /// Churn's requests, from the last library refresh. Nil until fetched.
    private var lastRequested: [RequestedItem]?
    /// Whether `downloads` has been fetched at least once.
    private var downloadsKnown = false

    /// Brings On its way in line with Churn: everything it is downloading and
    /// everything anyone requested that isn't here yet, however it was started.
    /// Waits until both lists have been read, so nothing is dropped by mistake.
    private func syncWithChurn(refreshedLibrary: Bool = false) {
        guard let lastRequested, downloadsKnown else { return }
        if arrivals.sync(requested: lastRequested, downloads: downloads.items, at: .now,
                         refreshedLibrary: refreshedLibrary, inLibrary: { library.item(for: $0) != nil }) {
            saveArrivals()
        }
    }

    /// Marks what the library now has as ready, and says so.
    private func checkArrivals() {
        let before = arrivals
        // Ready once the library has it and nothing is still downloading for
        // it (a show getting a new episode arrives when the episode does).
        // Until Churn's downloads are known, a title still downloading would
        // look arrived; wait for them. The demo's made-up entries need no wait.
        let new = downloadsKnown || demoArrivals
            ? arrivals.arrived({ library.item(for: $0) != nil && downloads.download(for: $0) == nil }, at: .now)
            : []
        arrivals.prune(at: .now)
        if let first = new.first {
            justArrived = first
            AccessibilityNotification.Announcement(String(localized: "\(first.title) is ready to watch.")).post()
        }
        if arrivals != before { saveArrivals() }
    }

    /// What Churn is downloading, so cards can show their progress.
    private(set) var downloads = Downloads()

    func refreshDownloads() async {
        guard !demoArrivals, let client, let latest = try? await client.downloads() else { return }
        let now = Date.now
        let due = arrivals.observeDownloads(from: downloadsKnown ? downloads : nil, to: latest,
                                            at: now, lastCheck: lastArrivalCheck)
        if latest != downloads { downloads = latest }
        downloadsKnown = true
        syncWithChurn()
        if due {
            lastArrivalCheck = now
            await refresh()
        }
    }

    /// Movies marked Not interested on this visit, hidden from every row at once.
    private(set) var hidden: Set<String> = []
    /// Movies favourited on this visit.
    private(set) var favourites: Set<String> = []

    func hide(_ movie: SearchResult) async {
        guard let client else { return }
        hidden.insert(movie.key)
        do { try await client.hide(movie) } catch { hidden.remove(movie.key) }
    }

    func favourite(_ movie: SearchResult) async {
        guard let client else { return }
        favourites.insert(movie.key)
        do { try await client.favourite(movie) } catch { favourites.remove(movie.key) }
    }

    func imageURL(_ itemId: String, _ kind: ChurnClient.ImageKind = .primary, width: Int) -> URL? {
        #if DEBUG
        // The demo's titles have their real artwork, straight from TMDB and TheTVDB.
        if let demo = transport as? DemoServer, demo.artwork { return demo.artworkURL(itemId: itemId, kind: kind) }
        #endif
        return client?.imageURL(itemId: itemId, kind: kind, maxWidth: width)
    }
}

/// SwiftUI has its own `LibraryItem` (for Xcode's library); in this app the name means Churn's.
typealias LibraryItem = ChurnAPI.LibraryItem

enum AppTab: Hashable { case home, movies, shows, discover, search, people, settings }

/// Pages reached from a card, besides a library title's own page.
enum Route: Hashable {
    case person(id: String, name: String)
    case learn
    case subject(LearnSubject)
    /// A movie from search or Discover, before it's downloaded.
    case movie(SearchResult)
}

extension AppModel {
    /// What a title from search has got to: asked for on this Apple TV, or
    /// downloading in Churn.
    func requestStatus(for result: SearchResult) -> Arrival.Status? {
        if let arrival = arrival(for: result) { return status(of: arrival) }
        guard let download = downloads.download(for: result) else { return nil }
        return Arrival(result, at: .now).status(step: nil, download: download, inLibrary: false)
    }

    /// Nobody has asked for it, or a movie was asked for (perhaps on the web)
    /// and never downloaded, or the last try here didn't work.
    func canRequest(_ result: SearchResult) -> Bool {
        if let status = requestStatus(for: result) { return status.canRetry }
        if result.canRequest { return true }
        return result.kind == .movie && result.inLibrary == true && result.available != true && result.tmdbId != nil
    }
}
