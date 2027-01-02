import ChurnAPI
import SwiftUI

/// Watching first, as on the TV: what's in progress, then the library in
/// shelves. Progress is Churn's, so it's the same here and on the TV.
struct HomeView: View {
    @Environment(PhoneModel.self) private var model
    /// The pages opened from Home, so a link or Siri can open one.
    @Binding var path: [Page]
    let showDownloads: () -> Void

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                VStack(alignment: .leading, spacing: 32) {
                    if !model.continueWatching.isEmpty {
                        Shelf("Continue Watching") {
                            ForEach(model.continueWatching) { ContinueCard(item: $0) }
                        }
                    }
                    if !model.movies.isEmpty {
                        Shelf("Movies") {
                            ForEach(model.movies) { ShelfPoster(item: $0) }
                        }
                    }
                    if !model.shows.isEmpty {
                        Shelf("Shows") {
                            ForEach(model.shows) { ShelfPoster(item: $0) }
                        }
                    }
                }
                .padding(.bottom, 24)
            }
            .overlay {
                if !model.reachable && model.library.isEmpty {
                    ContentUnavailableView {
                        Label("Can't Reach Churn", systemImage: "wifi.slash")
                    } description: {
                        Text("Your downloads play without a connection.")
                    } actions: {
                        Button("Go to Downloads", action: showDownloads)
                            .buttonStyle(.glassProminent)
                            .tint(Brand.accent)
                            .foregroundStyle(Brand.onAccent)
                    }
                } else if model.library.isEmpty && model.continueWatching.isEmpty {
                    ContentUnavailableView("Nothing to Watch Yet", systemImage: "play.rectangle",
                                           description: Text("Movies and shows in Churn's library appear here."))
                }
            }
            .refreshable { await model.refresh() }
            .navigationTitle("Home")
            .opensPages()
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { AccountMenu() }
            }
        }
        .screenLayout()
    }
}

/// A titled row that scrolls sideways, edge to edge.
struct Shelf<Content: View>: View {
    @Environment(\.screenLayout) private var layout
    let title: LocalizedStringKey
    @ViewBuilder let content: Content

    init(_ title: LocalizedStringKey, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ShelfTitle(title).padding(.horizontal, layout.margin)
            ScrollView(.horizontal) {
                LazyHStack(alignment: .top, spacing: 14) { content }
                    .scrollTargetLayout()
                    .padding(.horizontal, layout.margin)
            }
            .scrollIndicators(.hidden)
            .scrollTargetBehavior(.viewAligned)
        }
    }
}

/// Something in progress or up next: its picture, how far along, and a tap plays it.
struct ContinueCard: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.screenLayout) private var layout
    let item: ContinueWatchingItem

    private var episodeLine: String? {
        guard let title = item.episodeTitle else { return nil }
        return [Format.episode(item.seasonNumber, item.episodeNumber), title].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        Button {
            model.play(PlayRequest(itemId: item.id, title: item.episodeTitle ?? item.title))
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                Still(url: model.image(item.imageUrl) ?? model.image(item.id, item.wideImageKind, width: 640),
                      symbol: item.kind == .movie ? "film" : "tv")
                    .frame(width: layout.continueCardWidth)
                    .overlay(alignment: .bottom) {
                        if item.positionTicks > 0, item.upNext != true {
                            ProgressView(value: min(item.playedPercentage, 100), total: 100)
                                .tint(.white)
                                .padding(10)
                        }
                    }
                    .overlay(alignment: .center) {
                        Image(systemName: "play.fill")
                            .font(.title3)
                            .padding(14)
                            .glassEffect(.regular, in: .circle)
                    }
                Text(verbatim: item.title).font(.subheadline.weight(.semibold)).foregroundStyle(Brand.text).lineLimit(1)
                Text(verbatim: episodeLine ?? (item.upNext == true ? "" : remaining))
                    .font(.footnote).foregroundStyle(Brand.quiet).lineLimit(1)
            }
            .frame(width: layout.continueCardWidth, alignment: .leading)
        }
        .buttonStyle(.plain)
        .hoverEffect(.highlight)
        .accessibilityElement(children: .combine)
        .accessibilityHint(Text(item.positionTicks > 0 ? "Resumes playing" : "Plays"))
        // Touch and hold: start over, or save it for later, without opening the page.
        .contextMenu {
            let title = item.episodeTitle ?? item.title
            Button {
                model.play(PlayRequest(itemId: item.id, title: title))
            } label: {
                item.positionTicks > 0
                    ? Label("Resume", systemImage: "play.fill")
                    : Label("Play", systemImage: "play.fill")
            }
            if item.positionTicks > 0 {
                Button("Play from Beginning", systemImage: "arrow.counterclockwise") {
                    model.play(PlayRequest(itemId: item.id, title: title, startSeconds: 0))
                }
            }
            if model.offline.title(item.id) == nil, model.client != nil {
                Button("Download to \(ThisDevice.name)", systemImage: "arrow.down.circle") {
                    model.download(item.id, seriesId: item.seriesId)
                }
            }
        }
    }

    private var remaining: String {
        guard let runtime = item.runtimeTicks, runtime > item.positionTicks else { return "" }
        let minutes = Int(Ticks.seconds(runtime - item.positionTicks) / 60)
        return String(localized: "\(Format.duration(minutes: max(minutes, 1))) left")
    }
}

/// A 16:9 picture, with a quiet placeholder.
struct Still: View {
    let url: URL?
    var symbol = "tv"
    var ratio: Double = 16 / 9
    /// False for a picture that runs to the edges of the page.
    var framed = true

    var body: some View {
        Color.clear
            .aspectRatio(ratio, contentMode: .fit)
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
            .modifier(StillShape(framed: framed))
    }
}

private struct StillShape: ViewModifier {
    let framed: Bool

    func body(content: Content) -> some View {
        if framed { content.artworkShape() } else { content.clipped() }
    }
}

/// A poster in a shelf, opening its title page.
struct ShelfPoster: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.screenLayout) private var layout
    let item: ChurnAPI.LibraryItem

    var body: some View {
        NavigationLink(value: Page.title(item)) {
            VStack(alignment: .leading, spacing: 6) {
                Poster(url: model.image(item.id, width: 300), title: item.name,
                       symbol: item.type == .movie ? "film" : "tv")
                Text(verbatim: item.name).font(.footnote).lineLimit(1)
            }
            .frame(width: layout.shelfPosterWidth, alignment: .leading)
        }
        .buttonStyle(.plain)
        .hoverEffect(.highlight)
        .libraryContextMenu(item)
        .accessibilityElement(children: .combine)
    }
}
