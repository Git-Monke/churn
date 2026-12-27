import ChurnAPI
import SwiftUI

/// Poster sizes on Apple's grid: six across, 260 pt wide with 40 pt gaps.
enum CardSize {
    static let posterWidth: CGFloat = 260
    static let posterHeight: CGFloat = 390
    static let stillWidth: CGFloat = 400
    static let stillHeight: CGFloat = 225
}

/// Let long titles wrap within the card without compressing the status below.
struct ShelfTitleLabel: View {
    let title: String

    var body: some View {
        Text(verbatim: title)
            .font(.caption)
            .lineLimit(3)
            .minimumScaleFactor(0.85)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            // Leave room for the focused poster to grow below its frame.
            .padding(.top, 12)
    }
}

/// A poster that opens the title page.
struct PosterCard: View {
    @Environment(AppModel.self) private var model
    let item: LibraryItem

    var body: some View {
        NavigationLink(value: item) {
            VStack(alignment: .leading, spacing: 12) {
                Artwork(url: model.imageURL(item.id, width: 520), symbol: item.type == .movie ? "film" : "tv",
                        width: CardSize.posterWidth, height: CardSize.posterHeight)
                ShelfTitleLabel(title: item.name)
                    .frame(width: CardSize.posterWidth, alignment: .leading)
            }
        }
        .buttonStyle(.borderless)
        .focusedValue(\.shelfBackdrop, model.imageURL(item.id, .backdrop, width: 1920))
        .accessibilityAction(named: Text("Play"), play)
        // Play/Pause on the remote plays it without opening its page: a movie
        // from where it was left, a show from the episode in progress or up next.
        .onPlayPauseCommand(perform: play)
    }

    private func play() {
        switch item.type {
        case .movie:
            model.play(PlayRequest(itemId: item.id, title: item.name))
        case .series:
            if let episode = model.resumeItem(forSeries: item.id) {
                model.play(PlayRequest(itemId: episode.id, title: episode.episodeTitle ?? episode.title))
            }
        }
    }
}

/// A 16:9 still with a progress bar; plays straight away.
struct ContinueCard: View {
    @Environment(AppModel.self) private var model
    let item: ContinueWatchingItem

    private func play() { model.play(PlayRequest(itemId: item.id, title: item.episodeTitle ?? item.title)) }

    var body: some View {
        Button(action: play) {
            VStack(alignment: .leading, spacing: 12) {
                Artwork(url: item.imageUrl.flatMap { model.client?.resolve($0) } ?? model.imageURL(item.id, item.wideImageKind, width: 800), symbol: "play.rectangle",
                        width: CardSize.stillWidth, height: CardSize.stillHeight)
                    .overlay(alignment: .bottom) {
                        if item.playedPercentage > 0 {
                            ProgressView(value: min(item.playedPercentage, 100), total: 100)
                                .padding(16)
                                .accessibilityHidden(true)
                        }
                    }
                ShelfTitleLabel(title: item.title)
                if let line = [Format.episode(item.seasonNumber, item.episodeNumber), item.episodeTitle]
                    .compactMap({ $0 }).joined(separator: " · ").nilIfEmpty {
                    Text(line).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .frame(width: CardSize.stillWidth, alignment: .leading)
        }
        .buttonStyle(.borderless)
        .focusedValue(\.shelfBackdrop, model.imageURL(item.seriesId ?? item.id, .backdrop, width: 1920))
        .onPlayPauseCommand(perform: play)
        .accessibilityLabel(Text(verbatim: [item.title, Format.spokenEpisode(item.seasonNumber, item.episodeNumber), item.episodeTitle]
            .compactMap { $0 }.joined(separator: ", ")))
        .accessibilityValue(item.upNext == true || item.playedPercentage <= 0
            ? Text("Up next") : Text(verbatim: Format.watched(percent: item.playedPercentage)))
    }
}

/// Remote artwork with a quiet placeholder while it loads or when there is none.
/// Inside a borderless button, tvOS gives the image its rounded corners and the
/// focus lift; clipping it here would trap that lift inside the clip.
struct Artwork: View {
    let url: URL?
    var symbol = "photo"
    let width: CGFloat
    let height: CGFloat

    var body: some View {
        AsyncImage(url: url) { phase in
            if let image = phase.image {
                image.resizable().aspectRatio(contentMode: .fill)
                    .frame(width: width, height: height)
            } else {
                Image(systemName: symbol).font(.largeTitle).foregroundStyle(.secondary)
                    .frame(width: width, height: height)
                    .background(.quaternary, in: .rect(cornerRadius: 12))
            }
        }
        .frame(width: width, height: height)
        // Every card names its title in text; the picture adds nothing spoken.
        .accessibilityHidden(true)
    }
}

/// The grid behind Movies and Shows.
struct LibraryGrid: View {
    @Environment(AppModel.self) private var model
    let kind: LibraryItem.Kind

    private var title: LocalizedStringResource { kind == .movie ? "Movies" : "Shows" }
    private var items: [LibraryItem] { kind == .movie ? model.movies : model.shows }

    private let columns = Array(repeating: GridItem(.fixed(CardSize.posterWidth), spacing: 40), count: 6)

    var body: some View {
        ScrollView {
            if items.isEmpty {
                ContentUnavailableView("Nothing here yet", systemImage: "film.stack",
                                       description: Text("Titles appear once Churn has them in Jellyfin."))
            } else {
                LazyVGrid(columns: columns, alignment: .leading, spacing: 60) {
                    ForEach(items) { PosterCard(item: $0) }
                }
            }
        }
        .navigationTitle(Text(title))
    }
}

extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
