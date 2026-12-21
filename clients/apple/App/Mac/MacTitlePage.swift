import ChurnAPI
import SwiftUI

/// A movie or show: its picture, facts and overview, Play or Resume, and a
/// show's seasons and episodes.
struct MacTitlePage: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.openWindow) private var openWindow
    let item: ChurnAPI.LibraryItem
    /// In a window of its own, which has no "Open in New Window".
    var inOwnWindow = false
    /// A show's seasons and episodes, and getting the ones not here yet.
    @State private var getting: ShowGetting?
    private var detail: ShowDetail? { getting?.detail }
    private var problem: String? { getting?.problem }
    /// The window's content area, which sizes the picture across the top.
    @State private var viewport = CGSize(width: 1000, height: 700)

    private var symbol: String { item.type == .movie ? "film" : "tv" }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                header
                if problem != nil || detail != nil {
                    VStack(alignment: .leading, spacing: 18) {
                        if let problem {
                            Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.secondary)
                        }
                        if detail != nil { episodes }
                    }
                    .padding(.horizontal, 32)
                    .padding(.vertical, 24)
                }
                // Cast and crew, then for a movie its series and "More like this".
                TitleExtras(item: item)
                    .padding(.vertical, 24)
            }
        }
        .ignoresSafeArea(edges: .top)
        .onGeometryChange(for: CGSize.self) { $0.size } action: { viewport = $0 }
        .navigationTitle(item.name)
        .toolbar {
            if !inOwnWindow {
                ToolbarItem {
                    Button("Open in New Window", systemImage: "macwindow.badge.plus") {
                        openWindow(id: "title", value: item.id)
                    }
                }
            }
        }
        // Handoff: open the same page on the iPhone or iPad.
        .userActivity(ChurnActivity.titleType) { activity in
            guard let handoff = model.activity(forTitle: item.id) else { return }
            activity.title = item.name
            activity.addUserInfoEntries(from: handoff.userInfo)
            activity.webpageURL = model.client?.baseURL
            activity.isEligibleForHandoff = true
        }
        .task(id: item.id) { await load() }
    }

    /// The picture's height: as tall as its shape at this width, but no taller
    /// than the window (a movie's page is just this), or most of it for a show,
    /// whose episodes start below.
    static func heroHeight(viewport: CGSize, series: Bool) -> CGFloat {
        let natural = viewport.width * 9 / 16
        let room = viewport.height * (series ? 0.72 : 1)
        return max(420, min(natural, room))
    }

    /// The picture across the top, the poster, facts and overview over its foot.
    private var header: some View {
        Color.clear
            .frame(height: Self.heroHeight(viewport: viewport, series: item.type == .series))
            // Pinned to the top: a picture taller than the space loses its
            // foot, under the shade and text, not people's heads.
            .overlay(alignment: .top) {
                AsyncImage(url: model.image(item.id, .backdrop, width: ChurnClient.largestImageWidth)) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFill()
                    } else {
                        LinearGradient(colors: [Color(white: 0.2), Color(white: 0.1)], startPoint: .top, endPoint: .bottom)
                    }
                }
            }
            .overlay {
                LinearGradient(stops: [.init(color: .clear, location: 0.4),
                                       .init(color: .black.opacity(0.92), location: 1)],
                               startPoint: .top, endPoint: .bottom)
            }
            // Darker on the left, where the text is.
            .overlay {
                LinearGradient(stops: [.init(color: .black.opacity(0.55), location: 0),
                                       .init(color: .clear, location: 0.6)],
                               startPoint: .leading, endPoint: .trailing)
            }
            .clipped()
            .overlay(alignment: .bottomLeading) {
                HStack(alignment: .bottom, spacing: 26) {
                    Poster(url: model.image(item.id, width: 500), title: item.name, symbol: symbol)
                        .frame(width: 190)
                        .shadow(radius: 14)
                    VStack(alignment: .leading, spacing: 12) {
                        Text(verbatim: item.name).font(.largeTitle.bold())
                            .accessibilityAddTraits(.isHeader)
                        let facts = Format.facts(year: item.year,
                                                 runtimeMinutes: item.type == .movie ? item.runtimeMinutes : nil,
                                                 rating: item.officialRating)
                        if !facts.isEmpty { Text(verbatim: facts).foregroundStyle(.secondary) }
                        if let overview = item.overview {
                            Text(verbatim: overview)
                                .font(.title3)
                                .foregroundStyle(.primary.opacity(0.9))
                                .lineLimit(6)
                                .frame(maxWidth: 640, alignment: .leading)
                                .help(overview)
                        }
                        playButtons
                    }
                }
                .padding(.horizontal, 40)
                .padding(.bottom, 40)
            }
            .accessibilityElement(children: .contain)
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
        HStack(spacing: 10) {
            if let choice {
                Button {
                    model.play(choice.request)
                } label: {
                    Label { Text(verbatim: choice.label) } icon: { Image(systemName: "play.fill") }
                        .padding(.horizontal, 8)
                }
                .buttonStyle(.glassProminent)
                .tint(.white)
                .foregroundStyle(.black)
                .controlSize(.extraLarge)
                // Return plays, as Space does in the player.
                .keyboardShortcut(.defaultAction)
            }
            if item.type == .movie, model.resumeItem(for: item.id) != nil {
                Button("Start Over", systemImage: "arrow.counterclockwise") {
                    model.play(PlayRequest(itemId: item.id, title: item.name, startSeconds: 0))
                }
                .buttonStyle(.glass)
                .tint(nil)
                .controlSize(.extraLarge)
            }
            if let choice {
                // SharePlay: in a FaceTime call, the group watches it
                // together; otherwise the system offers to start a call.
                Button("Watch Together", systemImage: "shareplay") {
                    Task { await SharePlay.shared.start(choice.request) }
                }
                .buttonStyle(.glass)
                .tint(nil)
                .controlSize(.extraLarge)
            }
            CaptionsToggle()
        }
        .padding(.top, 4)
    }

    // MARK: Seasons and episodes

    @ViewBuilder private var episodes: some View {
        if let getting {
            MacShowEpisodes(getting: getting, preferredSeason: model.resumeItem(forSeries: item.id)?.seasonNumber)
                .id(item.id)
        }
    }

    private func load() async {
        guard item.type == .series else { return }
        if getting?.source != .jellyfin(item.id) {
            getting = model.showGetting(.jellyfin(item.id))
        }
        await getting?.load()
    }
}

/// Captions on or off for what plays next.
private struct CaptionsToggle: View {
    @State private var choice = CaptionsChoice.shared

    var body: some View {
        Toggle(isOn: choice.binding) {
            Label("Captions", systemImage: choice.on ? "captions.bubble.fill" : "captions.bubble")
        }
        .toggleStyle(.button)
        .buttonStyle(.glass)
        // Peach only while on.
        .tint(choice.on ? Brand.accent : nil)
        .controlSize(.extraLarge)
        .help(choice.on ? "Captions are on for what plays next" : "Captions are off for what plays next")
    }
}

/// A title in a window of its own.
struct MacTitleWindow: View {
    @Environment(PhoneModel.self) private var model
    let itemId: String?

    var body: some View {
        NavigationStack {
            if let item = model.library.first(where: { $0.id == itemId }) {
                MacTitlePage(item: item, inOwnWindow: true)
                    .opensPages()
            } else if model.phase != .ready {
                ProgressView()
            } else {
                ContentUnavailableView("Not in the Library", systemImage: "film",
                                       description: Text("This title isn't in Churn's library any more."))
            }
        }
        .frame(minWidth: 640, minHeight: 480)
        .playsRequests()
    }
}
