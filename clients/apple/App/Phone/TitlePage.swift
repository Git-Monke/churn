import ChurnAPI
import SwiftUI

/// A movie or show: its backdrop, facts and overview, Play or Resume, and a
/// show's seasons and episodes.
struct TitlePage: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.screenLayout) private var layout
    let item: ChurnAPI.LibraryItem
    /// A show's seasons and episodes, and getting the ones not here yet.
    @State private var getting: ShowGetting?
    private var detail: ShowDetail? { getting?.detail }
    private var problem: String? { getting?.problem }

    /// The fold across the page, while iPhone Duo is partly folded.
    @State private var fold: Fold?
    /// The page's height, to fill the screen with a movie's picture.
    @State private var height = 0.0
    /// Its safe area at the top and bottom, which a full page stays inside.
    @State private var insets = 0.0
    /// Its safe area at the top alone: the status bar and the back button.
    @State private var topInset = 0.0

    /// The height a page can use without running under the status bar or off the bottom.
    private var pageHeight: Double { max(height - insets, 200) }

    private var arrangement: TitleArrangement {
        TitleArrangement.choose(layout: layout, fold: fold, hasEpisodes: item.type == .series)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                content
                // Cast and crew, then for a movie its series and "More like this".
                TitleExtras(item: item)
            }
            .padding(.bottom, 24)
        }
        // The page's own frame, where the fold is measured: under the status
        // bar, so a picture can run to the top of the screen.
        .readFold(into: $fold)
        .ignoresSafeArea(edges: .top)
        .onGeometryChange(for: [Double].self) { proxy in
            [proxy.size.height, proxy.safeAreaInsets.top + proxy.safeAreaInsets.bottom, proxy.safeAreaInsets.top]
        } action: {
            height = $0[0]
            insets = $0[1]
            topInset = $0[2]
        }
        .background { if arrangement == .immersive { immersiveBackdrop } }
        .navigationBarTitleDisplayMode(.inline)
        // Handoff: open the same page on the Mac, or another iPhone or iPad.
        .userActivity(ChurnActivity.titleType) { activity in
            guard let handoff = model.activity(forTitle: item.id) else { return }
            activity.title = item.name
            activity.addUserInfoEntries(from: handoff.userInfo)
            activity.webpageURL = model.client?.baseURL
            activity.isEligibleForHandoff = true
        }
        .task(id: item.id) { await load() }
    }

    /// One page that changes shape, so folding and unfolding keep the chosen
    /// season and the scroll position.
    @ViewBuilder private var content: some View {
        switch arrangement {
        case .stacked where !layout.isLarge:
            // A phone held upright: the picture fills most of the first
            // screen with the title on it, as a poster would, and what to
            // do sits just under it, within reach of a thumb.
            VStack(alignment: .leading, spacing: 0) {
                hero
                VStack(alignment: .leading, spacing: 12) {
                    playButtons
                    if let overview = item.overview { Text(verbatim: overview).font(.callout).foregroundStyle(Brand.text) }
                    problemLabel
                    if detail != nil { episodes.padding(.top, 12) }
                }
                .padding(.horizontal, layout.margin)
                .padding(.top, 16)
            }
        case .stacked:
            VStack(alignment: .leading, spacing: 16) {
                backdrop(ratio: layout.isLarge ? 2.4 : 16 / 9)
                VStack(alignment: .leading, spacing: 12) {
                    info(overview: true)
                    if detail != nil { episodes.padding(.top, 12) }
                }
                .padding(.horizontal, layout.margin)
            }
        case let .columns(firstWidth):
            // The picture heads the first column, so the episodes beside it
            // start at the top of the screen rather than under a banner.
            HStack(alignment: .top, spacing: layout.margin) {
                VStack(alignment: .leading, spacing: 12) {
                    Still(url: backdropURL, symbol: symbol)
                    info(overview: true)
                }
                .frame(width: firstWidth)
                episodes
            }
            .padding(.horizontal, layout.margin)
            // The page runs under the status bar for the immersive picture;
            // columns start below it and the back button.
            .padding(.top, topInset)
        case .immersive:
            // The picture fills the screen behind the page; the facts and
            // buttons sit at its foot, on the side the eye starts.
            info(overview: true)
                .frame(width: layout.titleColumnWidth, alignment: .leading)
                .padding(.horizontal, layout.margin)
                // Its foot stays above the tab bar and home indicator.
                .frame(maxWidth: .infinity, minHeight: height - (insets - topInset), alignment: .bottomLeading)
        case let .book(firstWidth, secondStart):
            // Held like a book: one page each side of the fold, nothing across it.
            // A show: its picture and facts on the first page, its episodes on
            // the second. A movie: what to do on the first page, its picture
            // and story on the second.
            HStack(alignment: .top, spacing: 0) {
                VStack(alignment: .leading, spacing: 12) {
                    if item.type == .series { Still(url: backdropURL, symbol: symbol) }
                    info(overview: item.type == .series)
                }
                .frame(width: firstWidth, alignment: .leading)
                // A movie's facts and buttons sit at the foot of the page,
                // where the thumbs holding the phone can reach them.
                .frame(minHeight: item.type == .movie ? pageHeight : nil, alignment: .bottomLeading)
                .padding(.leading, layout.margin)
                Color.clear.frame(width: max(secondStart - firstWidth - layout.margin, 0))
                Group {
                    if item.type == .series {
                        episodes
                    } else {
                        // The picture fills the second page, its story over it.
                        Color.clear
                            .frame(height: pageHeight)
                            .overlay { backdropFill }
                            .overlay(alignment: .bottomLeading) {
                                if let overview = item.overview {
                                    Text(verbatim: overview).font(.callout).padding(20)
                                }
                            }
                            .clipShape(.rect(cornerRadius: 16))
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.trailing, layout.margin)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            // As with columns: the scroll view ignores the top safe area, so
            // the pages start below the status bar and back button here.
            .padding(.top, topInset)
        case let .tabletop(aboveHeight, belowStart):
            // Standing like a laptop: the picture and title face you above the
            // fold; what you touch lies flat below it.
            VStack(alignment: .leading, spacing: 0) {
                Color.clear
                    .frame(height: aboveHeight)
                    .overlay { backdropFill }
                    .overlay(alignment: .bottomLeading) {
                        titleBlock.padding(layout.margin).padding(.bottom, 4)
                    }
                    .clipped()
                    .accessibilityElement(children: .contain)
                Color.clear.frame(height: belowStart - aboveHeight)
                VStack(alignment: .leading, spacing: 12) {
                    playButtons
                    if let overview = item.overview { Text(verbatim: overview).font(.callout).foregroundStyle(Brand.text) }
                    problemLabel
                    if detail != nil { episodes.padding(.top, 12) }
                }
                .padding(.horizontal, layout.margin)
                .padding(.top, 12)
            }
        }
    }

    private var symbol: String { item.type == .movie ? "film" : "tv" }
    private var backdropURL: URL? { model.image(item.id, .backdrop, width: 1600) }

    /// The picture across the top of the page, fading into it.
    private func backdrop(ratio: Double) -> some View {
        Still(url: backdropURL, symbol: symbol, ratio: ratio, framed: false)
            .overlay(alignment: .bottom) {
                LinearGradient(colors: [.clear, Brand.page], startPoint: .top, endPoint: .bottom).frame(height: 80)
            }
            .accessibilityHidden(true)
    }

    /// The picture filling whatever space it's given, darkened at the foot
    /// so a title reads over it.
    private var backdropFill: some View {
        AsyncImage(url: backdropURL) { phase in
            if let image = phase.image {
                image.resizable().scaledToFill()
            } else {
                LinearGradient(colors: [Color(white: 0.2), Color(white: 0.1)], startPoint: .top, endPoint: .bottom)
                    .overlay { Image(systemName: symbol).font(.largeTitle).foregroundStyle(.tertiary) }
            }
        }
        .overlay {
            LinearGradient(stops: [.init(color: .clear, location: 0.35), .init(color: Brand.page.opacity(0.85), location: 1)],
                           startPoint: .top, endPoint: .bottom)
        }
        .accessibilityHidden(true)
    }

    /// The tall picture heading an upright phone's page: most of the first
    /// screen, under the status bar, the title over its foot.
    private var hero: some View {
        Color.clear
            // Sideways, a little over half the screen, so Play still shows
            // above the tab bar.
            // Before the page is measured, the upright minimum rather than nothing.
            .frame(height: height <= 0 ? 320
                   : layout.width > height ? height * 0.55 : max(topInset + pageHeight * 0.58, 320))
            .overlay {
                AsyncImage(url: backdropURL) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFill()
                    } else {
                        // No picture (yet): warm rather than gray, so the
                        // page still looks like Churn's.
                        LinearGradient(colors: [Brand.accent.opacity(0.55), Brand.accent.opacity(0.15), Brand.page],
                                       startPoint: .top, endPoint: .bottom)
                            .overlay { Image(systemName: symbol).font(.system(size: 56)).foregroundStyle(.white.opacity(0.3)) }
                    }
                }
                .accessibilityHidden(true)
            }
            .overlay {
                // Clear at the top, dark at the foot where the title sits,
                // fading into the page below.
                LinearGradient(stops: [.init(color: .black.opacity(0.35), location: 0),
                                       .init(color: .clear, location: 0.25),
                                       .init(color: .clear, location: 0.5),
                                       .init(color: Brand.page.opacity(0.75), location: 0.85),
                                       .init(color: Brand.page, location: 1)],
                               startPoint: .top, endPoint: .bottom)
                    .accessibilityHidden(true)
            }
            .overlay(alignment: .bottomLeading) {
                titleBlock
                    .shadow(color: .black.opacity(0.4), radius: 8)
                    .padding(.horizontal, layout.margin)
            }
            .clipped()
            .environment(\.colorScheme, .dark)
    }

    /// A movie's picture behind the whole page, darkened toward the facts.
    private var immersiveBackdrop: some View {
        backdropFill
            .overlay {
                LinearGradient(colors: [Brand.page.opacity(0.9), Brand.page.opacity(0.4), .clear],
                               startPoint: .leading, endPoint: .trailing)
            }
            .ignoresSafeArea()
    }

    private var titleBlock: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: item.name).heading(.page)
                .accessibilityAddTraits(.isHeader)
            let facts = Format.facts(year: item.year,
                                     runtimeMinutes: item.type == .movie ? item.runtimeMinutes : nil,
                                     rating: item.officialRating)
            if !facts.isEmpty { Text(verbatim: facts).font(.subheadline).foregroundStyle(Brand.quiet) }
        }
    }

    /// The title, its facts, Play and the rest, and (if asked) the overview.
    private func info(overview: Bool) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            titleBlock
            playButtons.padding(.vertical, 4)
            if overview, let text = item.overview { Text(verbatim: text).font(.callout).foregroundStyle(Brand.text) }
            problemLabel
        }
    }

    @ViewBuilder private var problemLabel: some View {
        if let problem {
            Label(problem, systemImage: "exclamationmark.triangle")
                .font(.footnote).foregroundStyle(Brand.quiet)
        }
    }

    // MARK: Play

    private struct Choice {
        let request: PlayRequest
        let label: String
    }

    /// What Play does: resume, the show's next episode, or the start.
    private var choice: Choice? {
        if item.type == .movie {
            if let resume = model.resumeItem(for: item.id) {
                return Choice(request: PlayRequest(itemId: item.id, title: item.name),
                              label: String(localized: "Resume from \(Format.clock(Ticks.seconds(resume.positionTicks)))"))
            }
            return Choice(request: PlayRequest(itemId: item.id, title: item.name, startSeconds: 0),
                          label: String(localized: "Play"))
        }
        if let resume = model.resumeItem(forSeries: item.id) {
            let which = Format.episode(resume.seasonNumber, resume.episodeNumber) ?? String(localized: "Next Episode")
            let starting = resume.upNext == true || resume.positionTicks == 0
            return Choice(request: PlayRequest(itemId: resume.id, title: resume.episodeTitle ?? item.name),
                          label: starting ? String(localized: "Play \(which)") : String(localized: "Resume \(which)"))
        }
        guard let first = detail?.episodes.first(where: { $0.playable && $0.seasonNumber > 0 }),
              let id = first.jellyfinId else { return nil }
        return Choice(request: PlayRequest(itemId: id, title: first.title, startSeconds: 0),
                      label: String(localized: "Play \(Format.episode(first.seasonNumber, first.episodeNumber) ?? "")"))
    }

    @ViewBuilder private var playButtons: some View {
        if let choice {
            VStack(alignment: .leading, spacing: 10) {
                Button {
                    model.play(choice.request)
                } label: {
                    Label { Text(verbatim: choice.label) } icon: { Image(systemName: "play.fill") }
                        .font(.headline)
                        .frame(maxWidth: .infinity)
                        .frame(height: 30)
                }
                .buttonStyle(.glassProminent)
                .tint(Brand.peach)
                .foregroundStyle(.black)
                .controlSize(.large)
                // Full width on a phone; on a large screen, a button's width
                // rather than a bar across the page.
                .frame(maxWidth: layout.isLarge ? 420 : .infinity, alignment: .leading)
                // Everything else, smaller, in one row under Play, as in
                // the TV app: one clear thing to do, and the rest nearby.
                ActionRow {
                    if item.type == .movie, model.resumeItem(for: item.id) != nil {
                        Button {
                            model.play(PlayRequest(itemId: item.id, title: item.name, startSeconds: 0))
                        } label: {
                            ActionLabel(Text("Start Over")) { Image(systemName: "arrow.counterclockwise") }
                        }
                        .buttonStyle(.plain)
                        .hoverEffect(.highlight)
                        .accessibilityLabel(Text("Play from Beginning"))
                    }
                    CaptionsButton()
                    // SharePlay: in a FaceTime call, the group watches it
                    // together; otherwise the system offers to start a call.
                    Button {
                        Task { await SharePlay.shared.start(choice.request) }
                    } label: {
                        ActionLabel(Text("Watch Together")) { Image(systemName: "shareplay") }
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    if item.type == .movie {
                        DownloadButton(itemId: item.id, seriesId: nil)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 6)
                if item.type == .movie, let problem = model.offline.problem(item.id) {
                    Text(verbatim: problem).font(.footnote).foregroundStyle(Brand.quiet)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }

    // MARK: Seasons and episodes

    @ViewBuilder private var episodes: some View {
        if let getting {
            ShowEpisodes(getting: getting,
                         preferredSeason: model.resumeItem(forSeries: item.id)?.seasonNumber,
                         seriesId: item.id)
                // Another show opened in this page: start its seasons afresh.
                .id(item.id)
        }
    }

    private func load() async {
        // A link can open another title in this same page; start it afresh
        // rather than showing the last show's seasons.
        guard item.type == .series else {
            getting = nil
            return
        }
        if getting?.source != .jellyfin(item.id) {
            getting = model.showGetting(.jellyfin(item.id))
        }
        await getting?.load()
    }
}
