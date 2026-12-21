import AppIntents
import ChurnAPI
import SwiftUI

@main
struct PhoneApp: App {
    @UIApplicationDelegateAdaptor(PhoneAppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase
    @State private var model: PhoneModel

    init() {
        let model = PhoneModel()
        _model = State(initialValue: model)
        // Siri, Shortcuts and Spotlight reach the app through the same model.
        AppDependencyManager.shared.add(dependency: model)
    }

    var body: some Scene {
        WindowGroup {
            Group {
                switch model.phase {
                case .ready:
                    PhoneTabs()
                        .signsInWaitingDevices()
                default:
                    SignInView()
                }
            }
            .environment(model)
            .tint(Brand.accent)
            // Dark, like the TV app: the artwork is the colour.
            .preferredColorScheme(.dark)
            .animation(.smooth, value: model.phase)
            .task { if !UnitTests.running { await model.start() } }
        }
        // A keyboard on iPad: the shortcuts its apps share, listed when
        // ⌘ is held and in the menu bar.
        .commands {
            CommandGroup(after: .toolbar) {
                Button("Refresh") { Task { await model.refresh() } }
                    .keyboardShortcut("r")
                    .disabled(model.phase != .ready)
                Button("Search") { model.searchRequested += 1 }
                    .keyboardShortcut("f")
                    .disabled(model.phase != .ready)
            }
        }
        .onChange(of: scenePhase) { _, phase in
            // Closed with something on its way: look now and then for it.
            if phase == .background { ReadyNotifications.shared.scheduleCheck(waiting: model.activeCount > 0) }
            if phase == .active { Task { await model.becameActive() } }
        }
        .backgroundTask(.appRefresh(ReadyNotifications.refreshTask)) {
            let waiting = await model.checkInBackground()
            await ReadyNotifications.shared.scheduleCheck(waiting: waiting)
        }
    }
}

/// Signed in: Home (watch), On its way, and Search in the tab bar's search field.
struct PhoneTabs: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var tab: PhoneTab = .home
    @State private var focusSearch = false
    @State private var player = PhonePlayer()
    @State private var homePath: [Page] = []
    @State private var query = ""
    /// The sidebar's order and what's hidden, as the person arranged it.
    @AppStorage("sidebarCustomization") private var customization: TabViewCustomization
    private let notifications = ReadyNotifications.shared

    enum PhoneTab: Hashable { case home, discover, onItsWay, downloads, search, movies, shows }

    var body: some View {
        TabView(selection: $tab) {
            Tab("Home", systemImage: "house", value: .home) {
                HomeView(path: $homePath, showDownloads: { tab = .downloads })
            }
            .customizationID("home")
            .customizationBehavior(.disabled, for: .sidebar, .tabBar)
            Tab("Discover", systemImage: "sparkles", value: .discover) {
                NavigationStack {
                    DiscoverPage()
                        .opensPages()
                        .toolbar {
                            ToolbarItem(placement: .topBarTrailing) { AccountMenu() }
                        }
                }
                .discoverMetrics()
                .screenLayout()
            }
            .customizationID("discover")
            Tab("On Its Way", systemImage: "shippingbox", value: .onItsWay) {
                OnItsWayView(findSomething: {
                    tab = .search
                    focusSearch = true
                })
                .screenLayout()
            }
            .badge(model.activeCount)
            .customizationID("onItsWay")
            Tab("Downloads", systemImage: "arrow.down.circle", value: .downloads) {
                DownloadsView()
                    .screenLayout()
            }
            .badge(model.offline.downloadingCount)
            .customizationID("downloads")
            Tab(value: .search, role: .search) {
                // Set out here, not inside each view: a view's own
                // environment comes from above it.
                FindView(focusSearch: $focusSearch, query: $query)
                    .screenLayout()
            }
            .customizationID("search")
            // The whole library by kind, as in Apple's TV app: only where
            // there is a sidebar. A phone's tab bar ignores "hidden in the
            // tab bar", so on a phone they would crowd it; there Home's
            // shelves have the same titles.
            if sizeClass == .regular {
                TabSection("Library") {
                    Tab("Movies", systemImage: "film", value: PhoneTab.movies) {
                        LibraryView(kind: .movies)
                            .screenLayout()
                    }
                    .customizationID("movies")
                    .defaultVisibility(.hidden, for: .tabBar)
                    Tab("Shows", systemImage: "tv", value: PhoneTab.shows) {
                        LibraryView(kind: .shows)
                            .screenLayout()
                    }
                    .customizationID("shows")
                    .defaultVisibility(.hidden, for: .tabBar)
                }
                .customizationID("library")
                .defaultVisibility(.hidden, for: .tabBar)
            }
        }
        // A tab bar on a phone; on a large screen it can open as a sidebar.
        .tabViewStyle(.sidebarAdaptable)
        .tabViewCustomization($customization)
        .tabViewSidebarHeader {
            Text("Churn")
                .font(.largeTitle.weight(.bold))
                .foregroundStyle(Brand.accent)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .onChange(of: model.playing) { _, request in
            guard let request else { return }
            player.closed = {
                model.playing = nil
                // Churn has the new position: show it in Continue Watching.
                Task { await model.refresh() }
            }
            player.present(request, client: model.client, offline: model.offline) { id in
                model.continueWatching.first { $0.id == id }?.positionTicks
            }
        }
        .onChange(of: model.searchRequested) {
            tab = .search
            focusSearch = true
        }
        // A tapped "ready to watch" opens On Its Way, where it is.
        .onChange(of: notifications.opened, initial: true) { _, key in
            guard key != nil else { return }
            tab = .onItsWay
            notifications.opened = nil
        }
        .modifier(Arrivals(tab: $tab, homePath: $homePath, query: $query))
        // Folded to a phone on Movies or Shows: those tabs are gone, so Home.
        .onChange(of: sizeClass) { _, size in
            if size != .regular, tab == .movies || tab == .shows { tab = .home }
        }
        .onChange(of: tab, initial: true) { _, tab in
            if tab == .onItsWay { notifications.clear() }
        }
        // Download progress, here and on every card, while the app is open.
        .task {
            while !Task.isCancelled {
                await model.refreshDownloads()
                try? await Task.sleep(for: .seconds(10))
            }
        }
    }
}

/// Where a link, Siri, Spotlight or Handoff asks the app to go.
private struct Arrivals: ViewModifier {
    @Environment(PhoneModel.self) private var model
    @Binding var tab: PhoneTabs.PhoneTab
    @Binding var homePath: [Page]
    @Binding var query: String

    func body(content: Content) -> some View {
        content
            // From the Live Activity, and churn://play and churn://title links.
            .onOpenURL { url in
                if let link = DeepLink(url: url) { model.open(link) }
                else if url.scheme == DeepLink.scheme, url.host() == "on-its-way" { tab = .onItsWay }
            }
            // SharePlay: what the group picks opens here (WatchTogether.swift).
            .task { if !UnitTests.running { SharePlay.shared.listen { model.open($0) } } }
            // Handoff from a Mac or another iPhone or iPad.
            .onContinueUserActivity(ChurnActivity.titleType, perform: carryOn)
            .onContinueUserActivity(ChurnActivity.watchingType, perform: carryOn)
            .onChange(of: model.destination, initial: true) { _, destination in
                guard let destination else { return }
                go(destination)
                model.destination = nil
            }
    }

    private func carryOn(_ activity: NSUserActivity) {
        _ = model.continueActivity(type: activity.activityType, userInfo: activity.userInfo)
    }

    private func go(_ destination: Destination) {
        switch destination {
        case let .page(item):
            tab = .home
            homePath = [.title(item)]
        case let .search(term):
            query = term
            tab = .search
        case .onItsWay:
            tab = .onItsWay
        }
    }
}
