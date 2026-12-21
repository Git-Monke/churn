import ChurnAPI
import SwiftUI

// The pages of the main window. The cards (`PosterCard`, `ResultCard`, their
// badges and status lines) are the iPhone and iPad app's; the pages around
// them are laid out for a Mac window.

private let posterColumns = [GridItem(.adaptive(minimum: 150, maximum: 190), spacing: 22, alignment: .top)]

/// Watching first, as on the TV and iPhone: what's in progress, then the
/// library in shelves.
struct MacHomePage: View {
    @Environment(PhoneModel.self) private var model
    @Environment(MacNavigator.self) private var navigator

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 30) {
                if !model.continueWatching.isEmpty {
                    MacShelf("Continue Watching") {
                        ForEach(model.continueWatching) { MacContinueCard(item: $0) }
                    }
                }
                if !model.movies.isEmpty {
                    MacShelf("Movies", seeAll: { navigator.show(.movies) }) {
                        ForEach(model.movies) { MacPosterTile(item: $0).frame(width: 150) }
                    }
                }
                if !model.shows.isEmpty {
                    MacShelf("Shows", seeAll: { navigator.show(.shows) }) {
                        ForEach(model.shows) { MacPosterTile(item: $0).frame(width: 150) }
                    }
                }
            }
            .padding(.vertical, 24)
        }
        .overlay {
            if !model.reachable && model.library.isEmpty {
                ContentUnavailableView("Can't Reach Churn", systemImage: "wifi.slash",
                                       description: Text("Check that this Mac is on the same network or tailnet as Churn."))
            } else if model.library.isEmpty && model.continueWatching.isEmpty {
                ContentUnavailableView("Nothing to Watch Yet", systemImage: "play.rectangle",
                                       description: Text("Movies and shows in Churn's library appear here."))
            }
        }
        .navigationTitle("Home")
    }
}

/// A titled row that scrolls sideways.
struct MacShelf<Content: View>: View {
    let title: LocalizedStringKey
    var seeAll: (() -> Void)?
    @ViewBuilder let content: Content

    init(_ title: LocalizedStringKey, seeAll: (() -> Void)? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.seeAll = seeAll
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                ShelfTitle(title)
                if let seeAll {
                    Button("See All", action: seeAll).buttonStyle(.link)
                }
            }
            .padding(.horizontal, 24)
            ScrollView(.horizontal) {
                LazyHStack(alignment: .top, spacing: 18) { content }
                    .scrollTargetLayout()
                    .padding(.horizontal, 24)
                    .padding(.vertical, 6)
            }
            .scrollIndicators(.automatic)
            .scrollTargetBehavior(.viewAligned)
        }
    }
}

/// A 16:9 picture, with a quiet placeholder.
struct MacStill: View {
    let url: URL?
    var symbol = "tv"

    var body: some View {
        Color.clear
            .aspectRatio(16 / 9, contentMode: .fit)
            .overlay {
                AsyncImage(url: url, transaction: Transaction(animation: .easeOut(duration: 0.25))) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFill()
                    } else {
                        LinearGradient(colors: [Color(white: 0.2), Color(white: 0.12)], startPoint: .top, endPoint: .bottom)
                            .overlay { Image(systemName: symbol).font(.title).foregroundStyle(.tertiary) }
                    }
                }
            }
            .clipShape(.rect(cornerRadius: 10))
    }
}

/// Something in progress or up next: a click plays it.
struct MacContinueCard: View {
    @Environment(PhoneModel.self) private var model
    let item: ContinueWatchingItem

    private var request: PlayRequest { PlayRequest(itemId: item.id, title: item.episodeTitle ?? item.title) }

    var body: some View {
        Button {
            model.play(request)
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                MacStill(url: model.image(item.imageUrl) ?? model.image(item.id, item.wideImageKind, width: 640),
                         symbol: item.kind == .movie ? "film" : "tv")
                    .overlay(alignment: .bottom) {
                        if item.positionTicks > 0, item.upNext != true {
                            ProgressView(value: min(item.playedPercentage, 100), total: 100)
                                .tint(.white).padding(10)
                        }
                    }
                    .overlay {
                        Image(systemName: "play.fill").font(.title3).padding(14)
                            .glassEffect(.regular, in: .circle)
                    }
                Text(verbatim: item.title).font(.headline).lineLimit(1)
                if let episode = item.episodeTitle {
                    Text(verbatim: [Format.episode(item.seasonNumber, item.episodeNumber), episode]
                        .compactMap { $0 }.joined(separator: " · "))
                        .font(.callout).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .frame(width: 280, alignment: .leading)
        }
        .buttonStyle(.plain)
        .pointerHover()
        .draggable(DeepLink.play(itemId: item.id).url)
        .contextMenu {
            Button("Play", systemImage: "play.fill") { model.play(request) }
            if item.positionTicks > 0 {
                Button("Play from Beginning", systemImage: "arrow.counterclockwise") {
                    model.play(PlayRequest(itemId: item.id, title: request.title, startSeconds: 0))
                }
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// A library title: its poster, a click opens its page.
struct MacPosterTile: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.openWindow) private var openWindow
    let item: ChurnAPI.LibraryItem

    var body: some View {
        NavigationLink(value: Page.title(item)) {
            PosterCard(url: model.image(item.id, width: 360), title: item.name,
                       symbol: item.type == .movie ? "film" : "tv", status: nil) {
                Text(item.year.map(String.init) ?? "").foregroundStyle(.secondary)
            }
        }
        .buttonStyle(.plain)
        .pointerHover()
        // Out to Notes, Messages or another Churn window, as a churn:// link.
        .draggable(DeepLink.title(itemId: item.id).url) {
            Poster(url: model.image(item.id, width: 200), title: item.name).frame(width: 100)
        }
        .contextMenu {
            LibraryMenuItems(item: item)
            Divider()
            Button("Open in New Window", systemImage: "macwindow.badge.plus") {
                openWindow(id: "title", value: item.id)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// All the household's movies, or all its shows.
struct MacLibraryPage: View {
    @Environment(PhoneModel.self) private var model
    let kind: ChurnAPI.LibraryItem.Kind

    private var items: [ChurnAPI.LibraryItem] { kind == .movie ? model.movies : model.shows }

    var body: some View {
        ScrollView {
            LazyVGrid(columns: posterColumns, spacing: 26) {
                ForEach(items) { MacPosterTile(item: $0) }
            }
            .padding(24)
        }
        .overlay {
            if items.isEmpty {
                ContentUnavailableView(kind == .movie ? "No Movies Yet" : "No Shows Yet",
                                       systemImage: kind == .movie ? "film" : "tv",
                                       description: Text("They appear here once they're in Churn's library."))
            }
        }
        .navigationTitle(kind == .movie ? "Movies" : "Shows")
        .navigationSubtitle(Text("\(items.count) titles"))
    }
}

/// Everything Churn is getting, until it's ready (ChurnKit's ArrivalList).
struct MacOnItsWayPage: View {
    @Environment(PhoneModel.self) private var model
    @Environment(MacNavigator.self) private var navigator

    var body: some View {
        ScrollView {
            LazyVGrid(columns: posterColumns, spacing: 26) {
                ForEach(model.arrivals.items) { MacArrivalTile(arrival: $0) }
            }
            .padding(24)
        }
        .overlay {
            if model.arrivals.items.isEmpty {
                ContentUnavailableView {
                    Label("Nothing on Its Way", systemImage: "shippingbox")
                } description: {
                    Text("Movies and shows you get appear here until they're ready to watch.")
                } actions: {
                    Button("Find Something New") { navigator.show(.find) }
                        .buttonStyle(.glassProminent)
                }
            }
        }
        .navigationTitle("On Its Way")
    }
}

/// Something on its way. A ready one opens its page; one that didn't work
/// offers to try again.
struct MacArrivalTile: View {
    @Environment(PhoneModel.self) private var model
    @Environment(MacNavigator.self) private var navigator
    let arrival: Arrival
    @State private var confirming = false

    var body: some View {
        let status = model.status(of: arrival)
        Button {
            if let item = model.library.item(for: arrival) {
                navigator.open(item)
            } else if status.canRetry {
                confirming = true
            }
        } label: {
            PosterCard(url: model.image(arrival.imageUrl), title: arrival.title,
                       symbol: arrival.kind == .movie ? "film" : "tv", status: status) {
                status.text.foregroundStyle(status.tint)
            }
        }
        .buttonStyle(.plain)
        .pointerHover()
        .accessibilityElement(children: .combine)
        .confirmationDialog(Text(verbatim: arrival.title), isPresented: $confirming) {
            Button("Try Again") { Task { await model.get(arrival.result) } }
        } message: {
            if case let .noCopy(detail?) = status { Text(verbatim: detail) }
            else if case let .failed(message) = status { Text(verbatim: message) }
        }
    }
}

/// Find: titles in the library first, then ones Churn can get. The words
/// come from the toolbar's search field, or text dropped on the page.
struct MacFindPage: View {
    @Environment(PhoneModel.self) private var model
    @Environment(MacNavigator.self) private var navigator
    @State private var response: SearchResponse?
    @State private var problem: String?

    private var trimmed: String { navigator.query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        let results = response?.query == trimmed ? response?.results ?? [] : []
        let matches = SearchMatches(query: trimmed, library: model.library, results: results)
        Group {
            if trimmed.isEmpty {
                ContentUnavailableView {
                    Label("Find Something New", systemImage: "sparkle.magnifyingglass")
                } description: {
                    Text("Search for a movie or show. Click one and Churn downloads the best copy for your Apple TV.")
                }
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 28) {
                        if !matches.inLibrary.isEmpty {
                            ShelfTitle("In Your Library")
                            LazyVGrid(columns: posterColumns, spacing: 26) {
                                ForEach(matches.inLibrary) { MacPosterTile(item: $0) }
                            }
                        }
                        if !matches.elsewhere.isEmpty {
                            ShelfTitle("Get Something New")
                            LazyVGrid(columns: posterColumns, spacing: 26) {
                                ForEach(matches.elsewhere) { ResultCard(result: $0) }
                            }
                        }
                        if let problem {
                            Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.secondary)
                        }
                    }
                    .padding(24)
                }
                .overlay {
                    if response?.query == trimmed, matches.inLibrary.isEmpty, matches.elsewhere.isEmpty, problem == nil {
                        ContentUnavailableView.search(text: trimmed)
                    } else if response?.query != trimmed, matches.inLibrary.isEmpty {
                        ProgressView()
                    }
                }
            }
        }
        .navigationTitle("Find Something New")
        // Text dragged in from anywhere is searched for.
        .dropDestination(for: String.self) { texts, _ in
            guard let text = texts.first?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return false }
            navigator.query = text
            return true
        }
        .task(id: trimmed) { await search(trimmed) }
    }

    private func search(_ text: String) async {
        guard let client = model.client, !text.isEmpty else {
            response = nil
            problem = nil
            return
        }
        // Wait for a pause in typing before asking Churn.
        do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
        do {
            let answer = try await client.search(text)
            guard !Task.isCancelled else { return }
            response = answer
            let down = answer.services.filter { $0.state != "ok" }.map(\.id.localizedCapitalized)
            problem = down.isEmpty ? nil
                : String(localized: "\(down.formatted(.list(type: .and))) didn't answer, so some titles may be missing.")
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            problem = error.localizedDescription
        }
    }
}
