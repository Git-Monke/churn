import ChurnPlayback
import SwiftUI

/// What's saved on this iPhone: movies, then shows with their episodes. Plays
/// without a connection; swipe to delete.
struct DownloadsView: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.screenLayout) private var layout

    private var offline: OfflineLibrary { model.offline }

    var body: some View {
        NavigationStack {
            List { Group {
                if !offline.shelf.movies.isEmpty {
                    Section {
                        ForEach(offline.shelf.movies) { SavedRow(title: $0) }
                            .onDelete { remove(offline.shelf.movies, at: $0) }
                    } header: {
                        ShelfTitle("Movies")
                    }
                }
                ForEach(offline.shelf.shows, id: \.name) { show in
                    Section {
                        ForEach(show.episodes) { SavedRow(title: $0) }
                            .onDelete { remove(show.episodes, at: $0) }
                    } header: {
                        ShelfTitle(LocalizedStringKey(show.name))
                    }
                }
                if offline.shelf.totalBytes > 0 {
                    Section {} footer: {
                        Text("Using \(offline.shelf.totalBytes.formatted(.byteCount(style: .file))) on this \(ThisDevice.name).")
                            .frame(maxWidth: .infinity)
                    }
                }
            }.listRowBackground(Color.clear) }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            // On a large screen, rows as wide as you'd read, not the whole screen.
            .frame(maxWidth: layout.readableWidth ?? .infinity)
            .overlay {
                if offline.shelf.titles.isEmpty {
                    ContentUnavailableView("No Downloads", systemImage: "arrow.down.circle",
                                           description: Text("Download movies and episodes to watch them without a connection."))
                }
            }
            .navigationTitle("Downloads")
            .onChurnPage()
            .toolbar {
                if !offline.shelf.titles.isEmpty {
                    ToolbarItem(placement: .topBarLeading) { EditButton() }
                }
                ToolbarItem(placement: .topBarTrailing) { AccountMenu() }
            }
        }
    }

    private func remove(_ titles: [OfflineTitle], at offsets: IndexSet) {
        let ids = offsets.map { titles[$0].id }
        Task { for id in ids { await offline.remove(id) } }
    }
}

/// A saved title: its picture, name, and how the download is going. Tapping a
/// ready one plays it; a failed one tries again.
struct SavedRow: View {
    @Environment(PhoneModel.self) private var model
    let title: OfflineTitle

    var body: some View {
        Button(action: act) {
            HStack(spacing: 14) {
                SavedArt(url: model.offline.artwork(title.id), symbol: title.isEpisode ? "tv" : "film")
                    .frame(width: title.isEpisode ? 112 : 56)
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: heading).font(.body.weight(.semibold)).lineLimit(2)
                    detail.font(.footnote).foregroundStyle(Brand.quiet).lineLimit(2)
                    if case let .downloading(progress) = title.state {
                        ProgressView(value: progress).tint(Brand.accent)
                    }
                }
                Spacer(minLength: 0)
                if title.isReady {
                    Image(systemName: "play.fill").foregroundStyle(Brand.quiet)
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .hoverEffect(.highlight)
        .accessibilityElement(children: .combine)
    }

    private var heading: String {
        guard title.isEpisode, let number = title.episodeNumber else { return title.name }
        return "\(number). \(title.name)"
    }

    private var detail: Text {
        switch title.state {
        case let .downloading(progress):
            Text("Downloading · \(progress.formatted(.percent.precision(.fractionLength(0))))")
        case .ready:
            Text(verbatim: [Format.episode(title.seasonNumber, title.episodeNumber),
                            title.bytes.map { $0.formatted(.byteCount(style: .file)) }]
                .compactMap { $0 }.joined(separator: " · "))
        case let .failed(message):
            Text("Didn't download: \(message) Tap to try again.")
        }
    }

    private func act() {
        switch title.state {
        case .ready: model.play(PlayRequest(itemId: title.id, title: title.name))
        case .failed: model.download(title.id, seriesId: title.seriesId)
        case .downloading: break
        }
    }
}

/// A saved picture from disk, so it shows with no connection.
struct SavedArt: View {
    let url: URL?
    let symbol: String

    var body: some View {
        Group {
            if let url, let image = UIImage(contentsOfFile: url.path) {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                LinearGradient(colors: [Color(white: 0.2), Color(white: 0.12)], startPoint: .top, endPoint: .bottom)
                    .overlay { Image(systemName: symbol).foregroundStyle(.tertiary) }
            }
        }
        .aspectRatio(symbol == "tv" ? 16 / 9 : 2 / 3, contentMode: .fit)
        .clipShape(.rect(cornerRadius: 6))
    }
}

/// Download, its progress, or Downloaded with a way to remove it: the same
/// control for a movie's page and each episode.
struct DownloadButton: View {
    @Environment(PhoneModel.self) private var model
    let itemId: String
    let seriesId: String?
    /// The round one under Play, or the small one on an episode row.
    var compact = false
    @State private var confirmingRemove = false

    var body: some View {
        let title = model.offline.title(itemId)
        Button {
            switch title?.state {
            case nil, .failed: model.download(itemId, seriesId: seriesId)
            case .downloading, .ready: confirmingRemove = true
            }
        } label: {
            if compact {
                icon(title).font(.title3).frame(width: 44, height: 44)
            } else {
                ActionLabel(label(title), highlighted: title?.isReady == true) { icon(title) }
            }
        }
        .sensoryFeedback(.success, trigger: title?.isReady == true) { _, ready in ready }
        .modifier(DownloadButtonStyle(compact: compact))
        .disabled(model.client == nil && title == nil)
        .accessibilityLabel(label(title))
        .confirmationDialog(Text(confirmTitle(title)), isPresented: $confirmingRemove, titleVisibility: .visible) {
            Button(isDownloading(title) ? "Stop Download" : "Remove Download", role: .destructive) {
                Task { await model.offline.remove(itemId) }
            }
        }
    }

    private func isDownloading(_ title: OfflineTitle?) -> Bool {
        if case .downloading = title?.state { true } else { false }
    }

    private func confirmTitle(_ title: OfflineTitle?) -> String {
        isDownloading(title)
            ? String(localized: "Stop downloading?")
            : String(localized: "Remove the download from this \(ThisDevice.name)?")
    }

    @ViewBuilder private func icon(_ title: OfflineTitle?) -> some View {
        switch title?.state {
        case nil:
            Image(systemName: model.offline.problems[itemId] == nil ? "arrow.down.circle" : "exclamationmark.arrow.circlepath")
        case let .downloading(progress):
            ProgressView(value: max(progress, 0.02))
                .progressViewStyle(.circular)
                .frame(width: 22, height: 22)
        case .ready:
            Image(systemName: "checkmark.circle.fill").foregroundStyle(Brand.accent)
        case .failed:
            Image(systemName: "exclamationmark.arrow.circlepath")
        }
    }

    private func label(_ title: OfflineTitle?) -> Text {
        switch title?.state {
        case nil: model.offline.problems[itemId] == nil ? Text("Download") : Text("Try Downloading Again")
        case let .downloading(progress): Text("Downloading \(progress.formatted(.percent.precision(.fractionLength(0))))")
        case .ready: Text("Downloaded")
        case .failed: Text("Try Downloading Again")
        }
    }
}

private struct DownloadButtonStyle: ViewModifier {
    let compact: Bool

    func body(content: Content) -> some View {
        if compact {
            content.buttonStyle(.plain).foregroundStyle(Brand.quiet)
        } else {
            content.buttonStyle(.plain)
        }
    }
}
