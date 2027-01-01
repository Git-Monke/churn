import ChurnAPI
import SwiftUI

/// A movie or show: backdrop, facts, overview, and Play/Resume focused first.
struct TitleView: View {
    let item: LibraryItem

    var body: some View {
        switch item.type {
        case .movie: MoviePage(item: item)
        case .series: ShowPage(item: item)
        }
    }
}

/// The top of a title page, shared by movies and shows.
struct TitleHeader<Actions: View>: View {
    @Environment(AppModel.self) private var model
    let itemId: String
    let title: String
    let facts: String
    let overview: String?
    @ViewBuilder let actions: Actions

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            Spacer(minLength: 260)
            Text(title).font(.system(size: 64, weight: .bold)).lineLimit(2)
            if !facts.isEmpty { Text(facts).font(.callout).foregroundStyle(.secondary) }
            if let overview {
                Text(overview).font(.body).lineLimit(4).frame(maxWidth: 1100, alignment: .leading)
            }
            HStack(spacing: 24) { actions }.padding(.top, 12)
        }
        .frame(maxWidth: .infinity, minHeight: 640, alignment: .bottomLeading)
        .background(alignment: .top) { Backdrop(url: model.imageURL(itemId, .backdrop, width: 1920)) }
    }
}

struct MoviePage: View {
    @Environment(AppModel.self) private var model
    let item: LibraryItem
    @FocusState private var playFocused: Bool

    var body: some View {
        let resume = model.resumeItem(for: item.id)
        ScrollView {
          VStack(alignment: .leading, spacing: 56) {
            TitleHeader(itemId: item.id, title: item.name,
                        facts: Format.facts(year: item.year, runtimeMinutes: item.runtimeMinutes, rating: item.officialRating),
                        overview: item.overview) {
                if let resume {
                    Button {
                        model.play(PlayRequest(itemId: item.id, title: item.name))
                    } label: {
                        Label("Resume from \(Format.clock(Ticks.seconds(resume.positionTicks)))", systemImage: "play.fill")
                    }
                    .focused($playFocused)
                    Button("Play from Beginning", systemImage: "arrow.counterclockwise") {
                        model.play(PlayRequest(itemId: item.id, title: item.name, startSeconds: 0))
                    }
                } else {
                    Button("Play", systemImage: "play.fill") {
                        model.play(PlayRequest(itemId: item.id, title: item.name, startSeconds: 0))
                    }
                    .focused($playFocused)
                }
            }
            CreditsShelf(itemId: item.id)
            if let tmdbId = item.tmdbId { MovieExtras(tmdbId: tmdbId) }
          }
        }
        .defaultFocus($playFocused, true)
        .watchesDownloads()
    }
}

struct ShowPage: View {
    @Environment(AppModel.self) private var model
    let item: LibraryItem
    /// The show's seasons and episodes, and getting the ones not here yet.
    @State private var getting: ShowGetting?
    @FocusState private var playFocused: Bool

    private var detail: ShowDetail? { getting?.detail }

    /// What Play does: the episode in progress or up next, else the first one available.
    private var next: (request: PlayRequest, label: LocalizedStringResource, spoken: LocalizedStringResource)? {
        if let resume = model.resumeItem(forSeries: item.id) {
            let which = Format.episode(resume.seasonNumber, resume.episodeNumber) ?? String(localized: "next episode")
            let spoken = Format.spokenEpisode(resume.seasonNumber, resume.episodeNumber) ?? which
            let starting = resume.upNext == true || resume.positionTicks == 0
            return (PlayRequest(itemId: resume.id, title: resume.episodeTitle ?? item.name),
                    starting ? "Play \(which)" : "Resume \(which)",
                    starting ? "Play \(spoken)" : "Resume \(spoken)")
        }
        let first = (detail?.episodes ?? []).first { $0.playable && $0.seasonNumber > 0 }
        guard let first, let id = first.jellyfinId else { return nil }
        return (PlayRequest(itemId: id, title: first.title, startSeconds: 0),
                "Play \(Format.episode(first.seasonNumber, first.episodeNumber) ?? "")",
                "Play \(Format.spokenEpisode(first.seasonNumber, first.episodeNumber) ?? "")")
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 48) {
                TitleHeader(itemId: item.id, title: item.name,
                            facts: Format.facts(year: item.year, runtimeMinutes: nil, rating: item.officialRating),
                            overview: item.overview) {
                    if let next {
                        Button {
                            model.play(next.request)
                        } label: {
                            Label { Text(next.label) } icon: { Image(systemName: "play.fill") }
                        }
                        .accessibilityLabel(Text(next.spoken))
                        .focused($playFocused)
                    }
                }
                if let problem = getting?.problem { Text(problem).foregroundStyle(.red) }
                if let getting, getting.detail != nil {
                    // Its own view, so choosing a season redraws only the seasons and episodes.
                    SeasonBrowser(getting: getting,
                                  initialSeason: getting.startingSeason(preferring: model.resumeItem(forSeries: item.id)?.seasonNumber),
                                  resumeId: model.resumeItem(forSeries: item.id)?.id)
                }
                CreditsShelf(itemId: item.id)
            }
        }
        .defaultFocus($playFocused, true)
        .task(id: item.id) {
            model.markSeen(item)
            if getting?.source != .jellyfin(item.id) { getting = model.showGetting(.jellyfin(item.id)) }
            await getting?.load()
        }
    }
}

/// A show from search: added to Churn when it opens, so its seasons and
/// episodes can be got a season or an episode at a time.
struct RequestedShowPage: View {
    @Environment(AppModel.self) private var model
    let route: ShowRoute
    @State private var getting: ShowGetting?

    private var result: SearchResult { route.result }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 48) {
                VStack(alignment: .leading, spacing: 20) {
                    Spacer(minLength: 260)
                    Text(result.title).font(.system(size: 64, weight: .bold)).lineLimit(2)
                    let facts = [result.year.map(String.init), getting?.detail?.series.network].compactMap { $0 }
                    if !facts.isEmpty { Text(facts.joined(separator: " · ")).font(.callout).foregroundStyle(.secondary) }
                    if let overview = getting?.detail?.series.overview ?? result.overview {
                        Text(overview).font(.body).lineLimit(4).frame(maxWidth: 1100, alignment: .leading)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 560, alignment: .bottomLeading)
                .background(alignment: .top) {
                    Backdrop(url: (getting?.detail?.series.imageUrl ?? result.imageUrl).flatMap { model.client?.resolve($0) })
                }
                if let getting {
                    if let problem = getting.problem {
                        Text(problem).foregroundStyle(.secondary)
                    } else if getting.detail == nil {
                        ProgressView().frame(maxWidth: .infinity)
                    } else {
                        SeasonBrowser(getting: getting, initialSeason: getting.startingSeason(preferring: nil), resumeId: nil)
                    }
                }
            }
        }
        .task(id: route) {
            guard let made = model.showGetting(.search(result)) else { return }
            getting = made
            await made.load()
        }
    }
}

/// Season tabs, Get Season, and the chosen season's episodes, opened at the
/// episode to watch next: moving down onto the row lands on it.
struct SeasonBrowser: View {
    let getting: ShowGetting
    /// The show's episode in progress or up next.
    let resumeId: String?
    @State private var season: Int?
    @State private var confirmingAll = false
    @FocusState private var focusedEpisode: String?

    init(getting: ShowGetting, initialSeason: Int?, resumeId: String?) {
        self.getting = getting
        self.resumeId = resumeId
        _season = State(initialValue: initialSeason)
    }

    private var seasons: [ShowSeason] { getting.shownSeasons }
    private func shown(_ season: Int?) -> [ShowEpisode] { getting.episodes(in: season ?? -1) }
    private func start(_ season: Int?) -> ShowEpisode? { ShowEpisode.start(in: shown(season), resumeId: resumeId) }
    private var current: ShowSeason? { seasons.first { $0.seasonNumber == season } }

    var body: some View {
        VStack(alignment: .leading, spacing: 28) {
            if seasons.count > 1 {
                SeasonTabs(seasons: seasons, selection: $season)
            } else if let only = seasons.first {
                Text(verbatim: only.name).font(.title3).fontWeight(.semibold)
            }
            seasonActions
            if getting.scanning { ProgressView("Scanning for episodes…") }
            if getting.libraryDelayed {
                Button("Check Library Again") { Task { await getting.checkLibraryAgain() } }
            }
            if let notice = getting.notice {
                Text(verbatim: notice).font(.callout).foregroundStyle(.secondary)
            }
            ScrollViewReader { proxy in
                ScrollView(.horizontal) {
                    LazyHStack(alignment: .top, spacing: 40) {
                        ForEach(shown(season)) { episode in
                            EpisodeCard(episode: episode, getting: getting).focused($focusedEpisode, equals: episode.id)
                        }
                    }
                }
                .scrollClipDisabled()
                .focusSection()
                .defaultFocus($focusedEpisode, start(season)?.id, priority: .userInitiated)
                .onAppear { scroll(proxy) }
                .onChange(of: season) { scroll(proxy) }
            }
        }
        .onChange(of: seasons.map(\.seasonNumber)) {
            if current == nil { season = getting.startingSeason(preferring: nil) }
        }
        .task(id: season) {
            getting.clearNotice()
            if let season { await getting.prepare(season: season) }
        }
        .modifier(SeasonEstimateRefresh(getting: getting, season: season))
        .task { await getting.watch() }
        .confirmationDialog(Text("Get Every Season?"), isPresented: $confirmingAll, titleVisibility: .visible) {
            Button("Get All Seasons") { Task { await getting.getAllSeasons() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            let offer = getting.allSeasonsOffer
            Text(verbatim: String(localized: "Churn downloads \(ShowGetting.amount(episodes: offer.episodes, bytes: offer.bytes)) for this Apple TV."))
        }
    }

    /// Get Season and Get All Seasons, when there's anything to get.
    @ViewBuilder private var seasonActions: some View {
        let button = current.flatMap { getting.seasonButton(for: $0) }
        let all = seasons.count > 1 && getting.allSeasonsOffer.episodes > 0
        if button != nil || all {
            HStack(spacing: 24) {
                if let current, let button {
                    Button {
                        Task { await getting.getSeason(current.seasonNumber) }
                    } label: {
                        Label {
                            Text(verbatim: "\(button.title) · \(button.detail)")
                        } icon: {
                            if case .working = getting.action(for: current.seasonNumber) {
                                ProgressView()
                            } else {
                                Image(systemName: "arrow.down.circle")
                            }
                        }
                    }
                    .downloadOptions { await getting.getSeason(current.seasonNumber, quality: $0) }
                }
                if all {
                    Button("Get All Seasons", systemImage: "square.stack.3d.down.right") { confirmingAll = true }
                }
            }
            .focusSection()
        }
    }

    private func scroll(_ proxy: ScrollViewProxy) {
        guard let id = start(season)?.id else { return }
        proxy.scrollTo(id, anchor: .leading)
    }
}

/// A row of season names above the episodes. As in Apple's TV app, moving
/// along it changes the season; there's nothing to press.
struct SeasonTabs: View {
    let seasons: [ShowSeason]
    @Binding var selection: Int?
    @FocusState private var focused: Int?

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(seasons) { s in
                    Button { selection = s.seasonNumber } label: { Text(verbatim: s.name) }
                        .buttonStyle(SeasonTabStyle(selected: s.seasonNumber == selection))
                        .focused($focused, equals: s.seasonNumber)
                        .accessibilityAddTraits(s.seasonNumber == selection ? .isSelected : [])
                }
            }
        }
        .scrollClipDisabled()
        .focusSection()
        .defaultFocus($focused, selection, priority: .userInitiated)
        .onChange(of: focused) { _, season in
            if let season { selection = season }
        }
    }
}

struct SeasonTabStyle: ButtonStyle {
    let selected: Bool

    func makeBody(configuration: Configuration) -> some View {
        Tab(label: configuration.label, selected: selected)
    }

    private struct Tab: View {
        @Environment(\.isFocused) private var focused
        @Environment(\.accessibilityReduceMotion) private var reduceMotion
        let label: ButtonStyleConfiguration.Label
        let selected: Bool

        var body: some View {
            label
                .font(.headline)
                .foregroundStyle(focused ? AnyShapeStyle(.black) : selected ? AnyShapeStyle(.primary) : AnyShapeStyle(.secondary))
                .padding(.horizontal, 28)
                .padding(.vertical, 12)
                .background(Capsule().fill(focused ? AnyShapeStyle(.white) : selected ? AnyShapeStyle(.white.opacity(0.18)) : AnyShapeStyle(.clear)))
                .scaleEffect(focused && !reduceMotion ? 1.06 : 1)
                .animation(.easeOut(duration: 0.15), value: focused)
        }
    }
}

struct EpisodeCard: View {
    @Environment(AppModel.self) private var model
    let episode: ShowEpisode
    let getting: ShowGetting
    @State private var confirmingGet = false
    @State private var confirmingStop = false

    private var playable: String? { episode.playable ? episode.jellyfinId : nil }

    /// Plays it, or offers to get it or stop its download.
    private func press() {
        if let id = playable {
            model.play(PlayRequest(itemId: id, title: episode.title))
            return
        }
        switch getting.action(for: episode) {
        case .get: confirmingGet = true
        case .downloading: confirmingStop = true
        default: break
        }
    }

    var body: some View {
        let action = getting.action(for: episode)
        Button(action: press) {
            VStack(alignment: .leading, spacing: 10) {
                Artwork(url: playable.flatMap { model.imageURL($0, width: 800) } ?? episode.imageUrl.flatMap { model.client?.resolve($0) },
                        symbol: "tv", width: CardSize.stillWidth, height: CardSize.stillHeight)
                    .opacity(playable == nil ? 0.4 : 1)
                    .overlay(alignment: .bottom) {
                        if case let .downloading(progress) = action {
                            ProgressView(value: progress).tint(Brand.peach).padding(16)
                        } else if let percent = episode.progressPercent, percent > 0, episode.played != true {
                            ProgressView(value: min(percent, 100), total: 100).padding(16).accessibilityHidden(true)
                        }
                    }
                    .overlay {
                        switch action {
                        case .get: Image(systemName: "arrow.down.circle").font(.system(size: 54)).foregroundStyle(.white.opacity(0.85))
                        case .working, .importing: ProgressView()
                        default: EmptyView()
                        }
                    }
                Text("\(episode.episodeNumber). \(episode.title)").font(.caption).lineLimit(1)
                Text(verbatim: getting.statusLine(for: episode, runtime: Format.duration(minutes:)))
                    .font(.caption2).foregroundStyle(.secondary).lineLimit(1)
            }
            .frame(width: CardSize.stillWidth, alignment: .leading)
        }
        // Not .disabled: a disabled card can't take focus, which stops the
        // row scrolling past it. Pressing one that can't be got does nothing.
        .buttonStyle(.borderless)
        .onPlayPauseCommand(perform: press)
        .accessibilityLabel(Text("Episode \(episode.episodeNumber), \(episode.title)"))
        .accessibilityValue(spokenStatus)
        .confirmationDialog(Text("Get Episode \(episode.episodeNumber)?"), isPresented: $confirmingGet, titleVisibility: .visible) {
            Button("Get Episode") { Task { await getting.getEpisode(episode) } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Churn downloads this episode to your library.")
        }
        .confirmationDialog(Text("Stop downloading this episode?"), isPresented: $confirmingStop, titleVisibility: .visible) {
            Button("Stop Download", role: .destructive) { Task { await getting.cancel(episode) } }
            Button("Cancel", role: .cancel) {}
        }
    }

    private var spokenStatus: Text {
        if episode.playable, episode.played != true, let percent = episode.progressPercent, percent > 0 {
            return Text(verbatim: Format.watched(percent: percent))
        }
        return Text(verbatim: getting.statusLine(for: episode, runtime: Format.duration(minutes:)))
    }
}
