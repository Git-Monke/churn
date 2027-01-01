import ChurnAPI
import SwiftUI

/// A show's seasons and episodes on the Mac: Get Season, Get All Seasons,
/// and on each episode Get, its download's progress, or Play.
struct MacShowEpisodes: View {
    let getting: ShowGetting
    var preferredSeason: Int?
    @State private var season: Int?
    @State private var confirmingAll = false

    private var seasons: [ShowSeason] { getting.shownSeasons }
    private var current: ShowSeason? { seasons.first { $0.seasonNumber == season } }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                ShelfTitle("Episodes")
                if seasons.count > 1 {
                    Picker("Season", selection: $season) {
                        ForEach(seasons) { Text(verbatim: $0.name).tag(Optional($0.seasonNumber)) }
                    }
                    .fixedSize()
                }
                Spacer(minLength: 0)
                if let current, let button = getting.seasonButton(for: current) {
                    seasonButton(current, title: button.title, detail: button.detail)
                }
                if seasons.count > 1, getting.allSeasonsOffer.episodes > 0 {
                    Menu {
                        Button("Get All Seasons…", systemImage: "square.stack.3d.down.right") { confirmingAll = true }
                    } label: {
                        Image(systemName: "ellipsis.circle")
                    }
                    .menuIndicator(.hidden)
                    .fixedSize()
                    .help("More")
                }
            }
            if getting.scanning { ProgressView("Scanning for episodes…") }
            if getting.libraryDelayed {
                Button("Check Library Again") { Task { await getting.checkLibraryAgain() } }
            }
            if let notice = getting.notice {
                Label(notice, systemImage: "info.circle").foregroundStyle(.secondary)
            }
            LazyVStack(spacing: 4) {
                ForEach(getting.episodes(in: season ?? -1)) { MacEpisodeRow(episode: $0, getting: getting) }
            }
        }
        .onChange(of: getting.detail?.seasons.count, initial: true) {
            if season == nil { season = getting.startingSeason(preferring: preferredSeason) }
        }
        .task(id: season) {
            getting.clearNotice()
            if let season { await getting.prepare(season: season) }
        }
        .modifier(SeasonEstimateRefresh(getting: getting, season: season))
        .task { await getting.watch() }
        .confirmationDialog(Text("Get Every Season?"), isPresented: $confirmingAll) {
            Button("Get All Seasons") { Task { await getting.getAllSeasons() } }
        } message: {
            let offer = getting.allSeasonsOffer
            Text(verbatim: String(localized: "Churn downloads \(ShowGetting.amount(episodes: offer.episodes, bytes: offer.bytes)) to your library."))
        }
    }

    private func seasonButton(_ season: ShowSeason, title: String, detail: String) -> some View {
        let working = { if case .working = getting.action(for: season.seasonNumber) { true } else { false } }()
        return Button {
            Task { await getting.getSeason(season.seasonNumber) }
        } label: {
            HStack(spacing: 8) {
                if working {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: "arrow.down.circle.fill")
                }
                Text(verbatim: title)
                Text(verbatim: detail).foregroundStyle(.secondary)
            }
        }
        .buttonStyle(.glass)
        .controlSize(.large)
        .downloadOptions { await getting.getSeason(season.seasonNumber, quality: $0) }
        .disabled(working)
    }
}

/// An episode: its still, number and title, how far it's watched, and Get or
/// its download's progress. A click plays it once it's here.
struct MacEpisodeRow: View {
    @Environment(PhoneModel.self) private var model
    let episode: ShowEpisode
    let getting: ShowGetting
    @State private var confirmingStop = false

    private var playable: String? { episode.playable ? episode.jellyfinId : nil }

    var body: some View {
        HStack(spacing: 8) {
            play
            action.padding(.trailing, 12)
        }
        .contextMenu {
            if let id = playable {
                Button("Play", systemImage: "play.fill") { model.play(PlayRequest(itemId: id, title: episode.title)) }
                Button("Play from Beginning", systemImage: "arrow.counterclockwise") {
                    model.play(PlayRequest(itemId: id, title: episode.title, startSeconds: 0))
                }
            }
            switch getting.action(for: episode) {
            case .get:
                Button("Get Episode", systemImage: "arrow.down.circle") { Task { await getting.getEpisode(episode) } }
            case .downloading:
                Button("Stop Download", systemImage: "stop.circle", role: .destructive) { confirmingStop = true }
            default:
                EmptyView()
            }
        }
        .confirmationDialog(Text("Stop downloading this episode?"), isPresented: $confirmingStop) {
            Button("Stop Download", role: .destructive) { Task { await getting.cancel(episode) } }
        }
    }

    @ViewBuilder private var action: some View {
        switch getting.action(for: episode) {
        case .get:
            Button("Get", systemImage: "arrow.down.circle") { Task { await getting.getEpisode(episode) } }
                .buttonStyle(.glass)
                .help("Get this episode")
        case .working, .importing:
            ProgressView().controlSize(.small).frame(width: 60)
        case let .downloading(progress):
            Button {
                confirmingStop = true
            } label: {
                Gauge(value: progress) { Image(systemName: "stop.fill") }
                    .gaugeStyle(.accessoryCircularCapacity)
                    .tint(Brand.accent)
                    .scaleEffect(0.6)
                    .frame(width: 40, height: 40)
            }
            .buttonStyle(.plain)
            .help("Downloading. Click to stop.")
            .accessibilityLabel(Text("Stop Downloading"))
        case .play, .upcoming, .notFound, .delayed:
            EmptyView()
        }
    }

    private var play: some View {
        Button {
            if let id = playable { model.play(PlayRequest(itemId: id, title: episode.title)) }
        } label: {
            HStack(alignment: .top, spacing: 14) {
                MacStill(url: playable.flatMap { model.image($0, width: 480) } ?? model.image(episode.imageUrl))
                    .frame(width: 200)
                    .opacity(playable == nil ? 0.4 : 1)
                    .overlay(alignment: .bottom) {
                        if let percent = episode.progressPercent, percent > 0, episode.played != true {
                            ProgressView(value: min(percent, 100), total: 100).tint(.white).padding(8)
                        }
                    }
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: "\(episode.episodeNumber). \(episode.title)").font(.headline)
                    Text(verbatim: getting.statusLine(for: episode, runtime: Format.duration(minutes:)))
                        .font(.callout).foregroundStyle(.secondary)
                    if let overview = episode.overview {
                        Text(verbatim: overview).font(.callout).foregroundStyle(.secondary).lineLimit(3)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(8)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .pointerHover()
        .disabled(playable == nil)
        .accessibilityElement(children: .combine)
    }
}

/// A show from search on the Mac: added to Churn when it opens.
struct MacShowPage: View {
    @Environment(PhoneModel.self) private var model
    let route: ShowRoute
    @State private var getting: ShowGetting?

    private var result: SearchResult { route.result }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                HStack(alignment: .bottom, spacing: 26) {
                    Poster(url: model.image(getting?.detail?.series.imageUrl ?? result.imageUrl), title: result.title, symbol: "tv")
                        .frame(width: 190)
                        .shadow(radius: 14)
                    VStack(alignment: .leading, spacing: 12) {
                        Text(verbatim: result.title).font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
                        let facts = [result.year.map(String.init), getting?.detail?.series.network].compactMap { $0 }
                        if !facts.isEmpty { Text(verbatim: facts.joined(separator: " · ")).foregroundStyle(.secondary) }
                        if let overview = getting?.detail?.series.overview ?? result.overview {
                            Text(verbatim: overview).font(.title3).lineLimit(6).frame(maxWidth: 640, alignment: .leading)
                        }
                    }
                }
                if let getting {
                    if let problem = getting.problem {
                        Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.secondary)
                    } else if getting.detail == nil {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 24)
                    } else {
                        MacShowEpisodes(getting: getting)
                    }
                }
            }
            .padding(32)
        }
        .navigationTitle(result.title)
        .task(id: route) {
            guard let made = model.showGetting(.search(result)) else { return }
            getting = made
            await made.load()
        }
    }
}
