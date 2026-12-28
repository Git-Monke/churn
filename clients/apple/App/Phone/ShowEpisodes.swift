import ChurnAPI
import SwiftUI

/// A show's seasons and episodes, with what each one offers: Play, Get, or
/// how far along its download is, as the iTunes Store sells a show by the
/// season or by the episode.
struct ShowEpisodes: View {
    @Environment(PhoneModel.self) private var model
    let getting: ShowGetting
    /// The season to open on, when there's a reason (where watching left off).
    var preferredSeason: Int?
    /// Jellyfin's id for the show, for saving episodes to this iPhone.
    var seriesId: String?
    @State private var season: Int?
    @State private var confirmingAll = false

    private var seasons: [ShowSeason] { getting.shownSeasons }
    private var current: ShowSeason? { seasons.first { $0.seasonNumber == season } }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            header
            if let current, let button = getting.seasonButton(for: current) {
                seasonButton(current, title: button.title, detail: button.detail)
            }
            if getting.scanning { ProgressView("Scanning for episodes…") }
            if getting.libraryDelayed {
                Button("Check Library Again") { Task { await getting.checkLibraryAgain() } }
            }
            if let notice = getting.notice {
                Label(notice, systemImage: "info.circle")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            ForEach(getting.episodes(in: season ?? -1)) { episode in
                EpisodeRow(episode: episode, seriesId: seriesId, getting: getting)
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
        .confirmationDialog(Text("Get Every Season?"), isPresented: $confirmingAll, titleVisibility: .visible) {
            Button("Get All Seasons") { Task { await getting.getAllSeasons() } }
        } message: {
            let offer = getting.allSeasonsOffer
            Text(verbatim: String(localized: "Churn downloads \(ShowGetting.amount(episodes: offer.episodes, bytes: offer.bytes)) to your library."))
        }
    }

    @ViewBuilder private var header: some View {
        HStack(alignment: .firstTextBaseline) {
            if seasons.count > 1 {
                // A heading that opens the list of seasons, lined up with the
                // rest of the page.
                Menu {
                    Picker("Season", selection: $season) {
                        ForEach(seasons) { Text(verbatim: $0.name).tag(Optional($0.seasonNumber)) }
                    }
                } label: {
                    HStack(spacing: 6) {
                        Text(verbatim: current?.name ?? "")
                        Image(systemName: "chevron.up.chevron.down").font(.footnote.weight(.semibold))
                            .foregroundStyle(.secondary)
                    }
                    .font(.title3.bold())
                    .foregroundStyle(.primary)
                }
                .accessibilityLabel(Text("Season"))
                .accessibilityValue(Text(verbatim: current?.name ?? ""))
            } else if let only = seasons.first {
                ShelfTitle(LocalizedStringKey(only.name))
            }
            Spacer(minLength: 0)
            if seasons.count > 1, getting.allSeasonsOffer.episodes > 0 {
                Menu {
                    Button("Get All Seasons", systemImage: "square.stack.3d.down.right") { confirmingAll = true }
                } label: {
                    Image(systemName: "ellipsis.circle").font(.title3)
                }
                .accessibilityLabel(Text("More"))
            }
        }
    }

    private func seasonButton(_ season: ShowSeason, title: String, detail: String) -> some View {
        Button {
            Task { await getting.getSeason(season.seasonNumber) }
        } label: {
            HStack(spacing: 12) {
                if case .working = getting.action(for: season.seasonNumber) {
                    ProgressView()
                } else {
                    Image(systemName: "arrow.down.circle.fill").font(.title2)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: title).font(.headline)
                    Text(verbatim: detail).font(.footnote).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 4)
        }
        .buttonStyle(.bordered)
        .tint(Brand.accent)
        .downloadOptions { await getting.getSeason(season.seasonNumber, quality: $0) }
        .disabled({ if case .working = getting.action(for: season.seasonNumber) { true } else { false } }())
        .sensoryFeedback(.success, trigger: getting.action(for: season.seasonNumber) == .none)
    }
}

/// An episode: its still, number and title, how far it's watched, and Get or
/// its download's progress when it isn't here yet.
struct EpisodeRow: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.screenLayout) private var layout
    let episode: ShowEpisode
    let seriesId: String?
    let getting: ShowGetting
    @State private var confirmingCancel = false

    private var playable: String? { episode.playable ? episode.jellyfinId : nil }

    var body: some View {
        HStack(alignment: .center, spacing: 4) {
            play
            if let id = playable, let seriesId {
                DownloadButton(itemId: id, seriesId: seriesId, compact: true)
            }
            action
        }
    }

    @ViewBuilder private var action: some View {
        switch getting.action(for: episode) {
        case .get:
            Button {
                Task { await getting.getEpisode(episode) }
            } label: {
                Image(systemName: "arrow.down.circle").font(.title2).frame(width: 44, height: 44)
            }
            .buttonStyle(.plain)
            .foregroundStyle(Brand.accent)
            .accessibilityLabel(Text("Get Episode \(episode.episodeNumber)"))
        case .working, .importing:
            ProgressView().frame(width: 44, height: 44)
        case let .downloading(progress):
            Button {
                confirmingCancel = true
            } label: {
                ZStack {
                    Circle().stroke(.secondary.opacity(0.3), lineWidth: 3)
                    Circle().trim(from: 0, to: max(progress, 0.03))
                        .stroke(Brand.accent, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                    Image(systemName: "stop.fill").font(.system(size: 9)).foregroundStyle(Brand.accent)
                }
                .frame(width: 26, height: 26)
                .frame(width: 44, height: 44)
                .animation(.smooth, value: progress)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("Stop Downloading"))
            .accessibilityValue(Text(verbatim: "\(Int((progress * 100).rounded()))%"))
            .confirmationDialog(Text("Stop downloading this episode?"), isPresented: $confirmingCancel, titleVisibility: .visible) {
                Button("Stop Download", role: .destructive) { Task { await getting.cancel(episode) } }
            }
        case .play, .upcoming, .notFound, .delayed:
            EmptyView()
        }
    }

    private var play: some View {
        Button {
            if let id = playable { model.play(PlayRequest(itemId: id, title: episode.title)) }
        } label: {
            HStack(alignment: .top, spacing: 12) {
                Still(url: playable.flatMap { model.image($0, width: 400) } ?? model.image(episode.imageUrl))
                    .frame(width: layout.episodeStillWidth)
                    .opacity(playable == nil ? 0.4 : 1)
                    .overlay(alignment: .bottom) {
                        if let percent = episode.progressPercent, percent > 0, episode.played != true {
                            ProgressView(value: min(percent, 100), total: 100).tint(.white).padding(8)
                        }
                    }
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: "\(episode.episodeNumber). \(episode.title)")
                        .font(.subheadline.weight(.semibold)).lineLimit(2)
                    Text(verbatim: getting.statusLine(for: episode, runtime: Format.duration(minutes:)))
                        .font(.footnote).foregroundStyle(.secondary)
                    if let overview = episode.overview {
                        Text(verbatim: overview).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
                    }
                }
                Spacer(minLength: 0)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .hoverEffect(.highlight)
        .disabled(playable == nil)
        .accessibilityElement(children: .combine)
    }
}

/// A show from search: added to Churn when it opens, so its seasons and
/// episodes can be got one by one or a season at a time.
struct ShowPage: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.screenLayout) private var layout
    let route: ShowRoute
    @State private var getting: ShowGetting?

    private var result: SearchResult { route.result }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack(alignment: .top, spacing: 16) {
                    Still(url: model.image(getting?.detail?.series.imageUrl ?? result.imageUrl), symbol: "tv", ratio: 2 / 3)
                        .frame(width: 120)
                        .clipShape(.rect(cornerRadius: 10))
                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: result.title).font(.title2.bold()).accessibilityAddTraits(.isHeader)
                        let facts = [result.year.map(String.init), getting?.detail?.series.network].compactMap { $0 }
                        if !facts.isEmpty {
                            Text(verbatim: facts.joined(separator: " · ")).font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                }
                if let overview = getting?.detail?.series.overview ?? result.overview {
                    Text(verbatim: overview).font(.callout)
                }
                if let getting {
                    if let problem = getting.problem {
                        Label(problem, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.secondary)
                    } else if getting.detail == nil {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 24)
                    } else {
                        ShowEpisodes(getting: getting).padding(.top, 8)
                    }
                }
            }
            .padding(layout.margin)
            .frame(maxWidth: 900, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .navigationTitle(Text(verbatim: result.title))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: route) {
            guard let made = model.showGetting(.search(result)) else { return }
            getting = made
            await made.load()
        }
    }
}
