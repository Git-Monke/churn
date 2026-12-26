import ChurnAPI
import SwiftUI

/// Watching first: what's in progress, at the top, with Resume focused.
struct HomeView: View {
    @Environment(AppModel.self) private var model
    @FocusedValue(\.shelfBackdrop) private var shelfBackdrop

    var body: some View {
        let hero = model.continueWatching.first.flatMap {
            model.imageURL($0.seriesId ?? $0.id, .backdrop, width: 1920)
        }
        ZStack {
            PageBackdrop(art: FocusedArt(hero: hero, shelf: shelfBackdrop))
            page
        }
    }

    private var page: some View {
        ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: 56) {
                if let hero = model.continueWatching.first {
                    Hero(item: hero)
                }
                OnItsWayShelf()
                if let problem = model.libraryProblem {
                    Text(problem).foregroundStyle(.red)
                }
                if !model.inProgress.isEmpty {
                    Shelf("Continue watching") { ForEach(model.inProgress) { ContinueCard(item: $0) } }
                }
                if !model.upNext.isEmpty {
                    Shelf("Up next") { ForEach(model.upNext) { ContinueCard(item: $0) } }
                }
                if !model.movies.isEmpty {
                    Shelf("Movies") { ForEach(model.movies) { PosterCard(item: $0) } }
                }
                if !model.shows.isEmpty {
                    Shelf("Shows") { ForEach(model.shows) { PosterCard(item: $0) } }
                }
                if model.library.isEmpty && model.libraryProblem == nil {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
        }
        .task { await model.refresh() }
    }
}

/// The most recent thing in progress, over its backdrop.
struct Hero: View {
    @Environment(AppModel.self) private var model
    let item: ContinueWatchingItem
    @FocusState private var resumeFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Spacer(minLength: 280)
            Text(item.title).font(.system(size: 64, weight: .bold)).lineLimit(1)
            if let episode = item.episodeTitle {
                Text([Format.episode(item.seasonNumber, item.episodeNumber), episode].compactMap { $0 }.joined(separator: " · "))
                    .font(.title3)
                    .accessibilityLabel(Text(verbatim: [Format.spokenEpisode(item.seasonNumber, item.episodeNumber), episode]
                        .compactMap { $0 }.joined(separator: ", ")))
            }
            Button {
                model.play(PlayRequest(itemId: item.id, title: item.episodeTitle ?? item.title))
            } label: {
                Label(item.positionTicks > 0 ? "Resume from \(Format.clock(Ticks.seconds(item.positionTicks)))" : "Play",
                      systemImage: "play.fill")
            }
            .focused($resumeFocused)
            .padding(.top, 8)
            .task {
                // tvOS focuses the tab bar at launch whatever the default
                // says; move focus to Resume once, as soon as it will take it.
                guard !model.launchFocusGiven else { return }
                model.launchFocusGiven = true
                // Stop the moment it lands, so a later try can't pull focus
                // back from a viewer who has already moved on.
                for _ in 0..<12 {
                    try? await Task.sleep(for: .milliseconds(250))
                    if resumeFocused { break }
                    resumeFocused = true
                }
            }
        }
        // The picture is the page's, behind everything (PageBackdrop).
        .frame(maxWidth: .infinity, minHeight: 640, alignment: .bottomLeading)
        .focusSection()
        .defaultFocus($resumeFocused, true)
    }
}

/// A full-bleed backdrop that fades into the page.
struct Backdrop: View {
    let url: URL?

    var body: some View {
        AsyncImage(url: url) { image in
            image.resizable().aspectRatio(contentMode: .fill)
        } placeholder: {
            Color.black.opacity(0.3)
        }
        .frame(maxWidth: .infinity)
        .frame(height: 870)
        .clipped()
        // Text sits bottom-left: darken from the left so white text stays
        // readable on a bright backdrop, then fade the bottom out into the
        // page (to transparent, so there is no seam against its background).
        .overlay {
            LinearGradient(colors: [.black.opacity(0.85), .black.opacity(0.4), .clear],
                           startPoint: .leading, endPoint: .trailing)
        }
        .mask {
            LinearGradient(colors: [.black, .black, .clear], startPoint: .top, endPoint: .bottom)
        }
        .padding(.horizontal, -80)
        .padding(.top, -170)
        .accessibilityHidden(true)
    }
}

/// A titled horizontal row, laid out as in Apple's media-catalog sample.
struct Shelf<Content: View>: View {
    let title: Text
    @ViewBuilder let content: Content

    /// A title in the app's own words, which is translated.
    init(_ title: LocalizedStringKey, @ViewBuilder content: () -> Content) {
        self.init(title: Text(title), content: content)
    }

    /// A title as given, such as a season name from Churn.
    init(title: Text, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            title.font(.title3).fontWeight(.semibold)
            ScrollView(.horizontal) {
                LazyHStack(alignment: .top, spacing: 40) { content }
            }
            .scrollClipDisabled()
        }
    }
}
