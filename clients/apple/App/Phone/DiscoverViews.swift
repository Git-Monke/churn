import ChurnAPI
import SwiftUI

// Finding something new, as on the TV: Discover (recommendations and
// Radarr's rows), Learn (documentaries by subject), people, and "More like
// this" under a movie. The same views on iPhone, iPad and Mac; only their
// sizes differ, and the title page each one opens.

/// A page a NavigationStack can open.
enum Page: Hashable {
    case title(ChurnAPI.LibraryItem)
    case person(id: String, name: String)
    case learn
    case subject(LearnSubject)
    /// A show from search or Discover: its seasons and episodes, to get.
    case show(ShowRoute)
    /// A movie from search or Discover, before it's downloaded.
    case movie(SearchResult)
}

/// What every NavigationStack in the app opens a `Page` with.
struct PageView: View {
    let page: Page

    var body: some View {
        // Here, not where it's opened, so every way in has the page's color.
        content.onChurnPage()
    }

    @ViewBuilder private var content: some View {
        switch page {
        case let .title(item):
            #if os(macOS)
            MacTitlePage(item: item)
            #else
            TitlePage(item: item)
            #endif
        case let .person(id, name): PersonPage(id: id, name: name)
        case .learn: LearnPage()
        case let .subject(subject): LearnSubjectPage(subject: subject)
        case let .movie(result): MoviePreviewPage(result: result)
        case let .show(route):
            #if os(macOS)
            MacShowPage(route: route)
            #else
            ShowPage(route: route)
            #endif
        }
    }
}

extension View {
    /// Opens the app's pages from links inside this stack.
    func opensPages() -> some View {
        onChurnPage()
            .navigationDestination(for: Page.self) { PageView(page: $0).discoverMetrics() }
    }
}

// MARK: Sizes

/// The discovery pages' sizes: the iPhone's or iPad's layout, or a Mac window's.
struct DiscoverMetrics {
    var margin: CGFloat
    var cardWidth: CGFloat
    var personSize: CGFloat
    var spacing: CGFloat

    static let mac = DiscoverMetrics(margin: 24, cardWidth: 150, personSize: 96, spacing: 30)
}

extension EnvironmentValues {
    @Entry var discoverMetrics = DiscoverMetrics.mac
}

extension View {
    /// Sizes the discovery views inside for this screen.
    func discoverMetrics() -> some View {
        #if os(iOS)
        modifier(PhoneMetrics())
        #else
        self
        #endif
    }
}

#if os(iOS)
private struct PhoneMetrics: ViewModifier {
    @Environment(\.screenLayout) private var layout

    func body(content: Content) -> some View {
        content.environment(\.discoverMetrics, DiscoverMetrics(
            margin: layout.margin, cardWidth: layout.shelfPosterWidth,
            personSize: layout.isLarge ? 96 : 76, spacing: 28))
    }
}
#endif

// MARK: Cards and rows

/// A title from Discover, Learn or a person page. One the household has opens
/// its page; any other can be downloaded or requested, as in search. A movie's
/// menu has Favourite and Not interested.
struct DiscoverCard: View {
    @Environment(PhoneModel.self) private var model
    let result: SearchResult

    var body: some View {
        Group {
            if let item = model.library.item(for: result) {
                NavigationLink(value: Page.title(item)) {
                    PosterCard(url: model.image(item.id, width: 300), title: item.name,
                               symbol: item.type == .movie ? "film" : "tv", status: nil, inLibrary: true) {
                        Text("In your library").foregroundStyle(Brand.quiet)
                    }
                }
                .buttonStyle(.plain)
                .pointerHover()
                .accessibilityElement(children: .combine)
            } else {
                ResultCard(result: result)
                    .overlay(alignment: .topTrailing) {
                        if model.favourites.contains(result.key) {
                            Image(systemName: "heart.fill")
                                .font(.caption)
                                .foregroundStyle(.pink)
                                .padding(6)
                                .background(.black.opacity(0.4), in: .circle)
                                .padding(6)
                                .accessibilityLabel(Text("Favourite"))
                        }
                    }
            }
        }
        .contextMenu {
            if result.kind == .movie, result.tmdbId != nil {
                if !model.favourites.contains(result.key) {
                    Button("Favourite", systemImage: "heart") { Task { await model.favourite(result) } }
                }
                Button("Not Interested", systemImage: "hand.thumbsdown") { Task { await model.hide(result) } }
            }
        }
    }
}

/// A titled row of titles from Churn that scrolls sideways, without the ones
/// marked Not interested. Nothing at all when it would be empty.
struct TitleRow: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.discoverMetrics) private var metrics
    let title: Text
    var subtitle: String?
    let results: [SearchResult]

    init(_ title: LocalizedStringKey, results: [SearchResult]) {
        self.init(title: Text(title), results: results)
    }

    init(title: Text, subtitle: String? = nil, results: [SearchResult]) {
        self.title = title
        self.subtitle = subtitle
        self.results = results
    }

    var body: some View {
        let shown = results.filter { !model.hidden.contains($0.key) }
        if !shown.isEmpty {
            Row(title: title, subtitle: subtitle) {
                ForEach(shown) { DiscoverCard(result: $0).frame(width: metrics.cardWidth) }
            }
        }
    }
}

/// A titled row that scrolls sideways, edge to edge.
private struct Row<Content: View>: View {
    @Environment(\.discoverMetrics) private var metrics
    let title: Text
    var subtitle: String?
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                title.heading(.shelf).accessibilityAddTraits(.isHeader)
                if let subtitle {
                    Text(verbatim: subtitle).font(.callout).foregroundStyle(Brand.quiet)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, metrics.margin)
            ScrollView(.horizontal) {
                LazyHStack(alignment: .top, spacing: 14) { content }
                    .scrollTargetLayout()
                    .padding(.horizontal, metrics.margin)
                    .padding(.vertical, 4)
            }
            .scrollIndicators(.hidden)
            .scrollTargetBehavior(.viewAligned)
        }
    }
}

extension View {
    /// Keeps download progress current while the page is on screen.
    func watchesDownloads() -> some View { modifier(DownloadWatcher()) }
}

private struct DownloadWatcher: ViewModifier {
    @Environment(PhoneModel.self) private var model

    func body(content: Content) -> some View {
        content.task {
            while !Task.isCancelled {
                await model.refreshDownloads()
                // Churn's own page refreshes this often; downloads move slowly.
                try? await Task.sleep(for: .seconds(10))
            }
        }
    }
}

/// A page's note, its spinner while loading, or nothing.
private struct LoadState: View {
    @Environment(\.discoverMetrics) private var metrics
    let loading: Bool
    let problem: String?

    var body: some View {
        if let problem {
            Label(problem, systemImage: "exclamationmark.triangle")
                .font(.callout).foregroundStyle(Brand.quiet)
                .padding(.horizontal, metrics.margin)
        } else if loading {
            ProgressView().frame(maxWidth: .infinity).padding(.vertical, 40)
        }
    }
}

// MARK: Discover

/// Learn first, then Radarr's suggestions for this person, then Discover's
/// rows: trending, popular, and the household's own lists.
struct DiscoverPage: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.discoverMetrics) private var metrics
    @State private var recommended: RecommendationsResponse?
    @State private var discover: DiscoverResponse?
    @State private var hasDiscovery = false
    @State private var problem: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: metrics.spacing) {
                let rows = rowsAroundLearn(discover?.rows ?? [])
                if let recommended {
                    TitleRow("Recommended for You", results: recommended.results)
                }
                ForEach(rows.above) { row in
                    TitleRow(title: Text(verbatim: row.title), subtitle: row.subtitle, results: row.results)
                }
                if hasDiscovery { LearnBanner().padding(.horizontal, metrics.margin) }
                ForEach(rows.below) { row in
                    TitleRow(title: Text(verbatim: row.title), subtitle: row.subtitle, results: row.results)
                }
                LoadState(loading: recommended == nil && discover == nil, problem: problem)
            }
            .padding(.vertical, 16)
        }
        .navigationTitle("Discover")
        .task { await load() }
        .refreshable { await load() }
        .watchesDownloads()
    }

    private func load() async {
        guard let client = model.client else { return }
        async let rec = client.recommendations()
        async let dis = client.discover()
        do {
            let (r, d) = try await (rec, dis)
            hasDiscovery = true
            recommended = r
            discover = d
            problem = serviceNote(r.state == "ok" ? d.state : r.state, detail: r.detail ?? d.detail)
        } catch ChurnError.http(status: 404, code: _, message: _) {
            hasDiscovery = false
            recommended = nil
            discover = nil
            problem = String(localized: "This server doesn’t offer recommendations. Use Search to find a movie or show.")
        } catch is CancellationError {
            return
        } catch {
            problem = error.localizedDescription
        }
    }
}

/// Discover's way into Learn: a wide card with a few subjects' symbols.
struct LearnBanner: View {
    var body: some View {
        NavigationLink(value: Page.learn) {
            ZStack(alignment: .leading) {
                LinearGradient(colors: [Color(red: 0.10, green: 0.35, blue: 0.60), Color(red: 0.35, green: 0.15, blue: 0.55)],
                               startPoint: .leading, endPoint: .trailing)
                Image(systemName: "atom")
                    .font(.system(size: 72))
                    .foregroundStyle(.white.opacity(0.18))
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .padding(.trailing, 16)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Label("Learn Something", systemImage: "graduationcap.fill")
                        .heading(.shelf, in: .white)
                    Text("Documentaries on science, space, history, music and more")
                        .font(.footnote).foregroundStyle(.white.opacity(0.85))
                        .lineLimit(2)
                }
                .foregroundStyle(.white)
                .padding(.horizontal, 20)
                .padding(.trailing, 72)
            }
            .frame(maxWidth: .infinity, minHeight: 96)
            .clipShape(.rect(cornerRadius: 16))
            .contentShape(.rect(cornerRadius: 16))
        }
        .buttonStyle(.plain)
        .pointerHover()
    }
}

// MARK: Learn

/// A subject's tile: its colours, its symbol and its name.
struct TopicTile: View {
    let topic: Topic

    var body: some View {
        NavigationLink(value: Page.subject(topic.subject)) {
            ZStack(alignment: .bottomLeading) {
                LinearGradient(colors: topic.colors, startPoint: .topLeading, endPoint: .bottomTrailing)
                Image(systemName: topic.symbol)
                    .font(.system(size: 64))
                    .foregroundStyle(.white.opacity(0.18))
                    .offset(x: 16, y: 12)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 6) {
                    Image(systemName: topic.symbol).font(.title3.weight(.semibold)).accessibilityHidden(true)
                    Text(verbatim: topic.label).font(.headline).lineLimit(2)
                }
                .foregroundStyle(.white)
                .padding(12)
            }
            .frame(height: 104)
            .clipShape(.rect(cornerRadius: 14))
            .contentShape(.rect(cornerRadius: 14))
        }
        .buttonStyle(.plain)
        .pointerHover()
        .accessibilityLabel(Text(verbatim: topic.label))
    }
}

/// Documentaries and docuseries: subjects to explore, then shelves picked for
/// this person's interests and for being good.
struct LearnPage: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.discoverMetrics) private var metrics
    @State private var learn: LearnResponse?
    @State private var problem: String?

    /// Churn lists only subjects with something in them; until it answers,
    /// or without a TMDB key, every subject is offered.
    private var topics: [Topic] {
        guard let subjects = learn?.subjects, !subjects.isEmpty else { return Topic.all }
        return subjects.map(Topic.of)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: metrics.spacing) {
                VStack(alignment: .leading, spacing: 12) {
                    Text("Documentaries and docuseries worth an evening. Pick a subject to explore.")
                        .foregroundStyle(Brand.quiet)
                    if let interests = learn?.interests?.topics, !interests.isEmpty {
                        interestsLine(interests)
                    }
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 12)], spacing: 12) {
                        ForEach(topics) { TopicTile(topic: $0) }
                    }
                }
                .padding(.horizontal, metrics.margin)
                ForEach(learn?.rows ?? []) { row in
                    TitleRow(title: Text(verbatim: row.title), subtitle: row.subtitle, results: row.results)
                }
                LoadState(loading: learn == nil, problem: problem)
            }
            .padding(.vertical, 16)
        }
        .navigationTitle("Learn Something")
        .task { await load() }
        .watchesDownloads()
    }

    private func interestsLine(_ interests: [String]) -> some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                Text("Your interests:").foregroundStyle(Brand.quiet)
                ForEach(interests.prefix(6), id: \.self) { topic in
                    Text(verbatim: topic)
                        .padding(.horizontal, 10).padding(.vertical, 4)
                        .background(.quaternary, in: .capsule)
                }
            }
            .font(.footnote)
        }
        .scrollIndicators(.hidden)
    }

    private func load() async {
        guard let client = model.client else { return }
        do {
            let answer = try await client.learn()
            learn = answer
            problem = serviceNote(answer.state, detail: nil)
        } catch is CancellationError {
            return
        } catch {
            problem = error.localizedDescription
        }
    }
}

/// One subject: a banner in its colours, then Churn's shelves for it.
struct LearnSubjectPage: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.discoverMetrics) private var metrics
    let subject: LearnSubject
    @State private var answer: LearnSubjectResponse?
    @State private var problem: String?

    var body: some View {
        let topic = Topic.of(subject)
        ScrollView {
            VStack(alignment: .leading, spacing: metrics.spacing) {
                banner(topic).padding(.horizontal, metrics.margin)
                ForEach(answer?.rows ?? []) { row in
                    TitleRow(title: Text(verbatim: row.title), subtitle: row.subtitle, results: row.results)
                }
                LoadState(loading: answer == nil, problem: problem)
                if let answer, answer.rows.isEmpty, answer.state == "ok" {
                    ContentUnavailableView("Nothing Here Yet", systemImage: topic.symbol,
                                           description: Text("Churn found no documentaries for this subject."))
                }
            }
            .padding(.vertical, 16)
        }
        .navigationTitle(Text(verbatim: topic.label))
        .task(id: subject.id) { await load() }
        .watchesDownloads()
    }

    private func banner(_ topic: Topic) -> some View {
        ZStack(alignment: .bottomLeading) {
            LinearGradient(colors: topic.colors, startPoint: .topLeading, endPoint: .bottomTrailing)
            Image(systemName: topic.symbol)
                .font(.system(size: 120))
                .foregroundStyle(.white.opacity(0.14))
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .trailing)
                .padding(.trailing, 24)
                .accessibilityHidden(true)
            Label(topic.label, systemImage: topic.symbol)
                .heading(.banner, in: .white)
                .padding(20)
        }
        .frame(height: 160)
        .clipShape(.rect(cornerRadius: 18))
    }

    private func load() async {
        guard let client = model.client else { return }
        do {
            let answer = try await client.learnSubject(subject.id)
            self.answer = answer
            problem = serviceNote(answer.state, detail: nil)
        } catch is CancellationError {
            return
        } catch {
            problem = error.localizedDescription
        }
    }
}

// MARK: People

/// Cast and crew on a title page; each opens their page.
struct CreditsRow: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.discoverMetrics) private var metrics
    let itemId: String
    @State private var people: [PersonCredit] = []

    var body: some View {
        // A VStack, not a Group: an empty Group has no view, so its task
        // would never run and the row would never load.
        VStack(alignment: .leading) {
            if !people.isEmpty {
                Row(title: Text("Cast & Crew")) {
                    ForEach(people) { PersonCard(person: $0) }
                }
            }
        }
        .task(id: itemId) {
            guard let client = model.client, let credits = try? await client.credits(itemId: itemId) else { return }
            // Someone both acts and directs: show them once, as cast.
            var seen = Set<String>()
            people = (credits.cast + credits.crew).filter { seen.insert($0.id).inserted }
        }
    }
}

struct PersonCard: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.discoverMetrics) private var metrics
    let person: PersonCredit

    var body: some View {
        NavigationLink(value: Page.person(id: person.id, name: person.name)) {
            VStack(spacing: 6) {
                PersonPhoto(url: model.image(person.imageUrl), name: person.name, size: metrics.personSize)
                Text(verbatim: person.name).font(.footnote.weight(.semibold)).foregroundStyle(Brand.text).lineLimit(1)
                if let role = person.role {
                    Text(verbatim: role).font(.caption).foregroundStyle(Brand.quiet).lineLimit(1)
                }
            }
            .frame(width: metrics.personSize + 24)
        }
        .buttonStyle(.plain)
        .pointerHover()
        .accessibilityElement(children: .combine)
    }
}

struct PersonPhoto: View {
    let url: URL?
    let name: String
    let size: CGFloat

    var body: some View {
        AsyncImage(url: url) { phase in
            if let image = phase.image {
                image.resizable().scaledToFill()
            } else {
                Text(verbatim: String(name.prefix(1)))
                    .font(.system(size: size * 0.4, weight: .semibold))
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(.quaternary)
            }
        }
        .frame(width: size, height: size)
        .clipShape(.circle)
        .accessibilityHidden(true)
    }
}

/// Someone's page: their titles in the library, then their other films.
struct PersonPage: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.discoverMetrics) private var metrics
    let id: String
    let name: String
    @State private var page: PersonResponse?
    @State private var problem: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: metrics.spacing) {
                header.padding(.horizontal, metrics.margin)
                if let page, !page.library.isEmpty {
                    Row(title: Text("In Your Library")) {
                        ForEach(page.library) { item in
                            NavigationLink(value: Page.title(item)) {
                                PosterCard(url: model.image(item.id, width: 300), title: item.name,
                                           symbol: item.type == .movie ? "film" : "tv", status: nil) {
                                    Text(item.year.map(String.init) ?? "").foregroundStyle(Brand.quiet)
                                }
                            }
                            .buttonStyle(.plain)
                            .pointerHover()
                            .frame(width: metrics.cardWidth)
                        }
                    }
                }
                if let page {
                    TitleRow(title: Text("More from \(page.person.name)"), results: page.more.results)
                }
                LoadState(loading: page == nil, problem: problem)
            }
            .padding(.vertical, 16)
        }
        .navigationTitle(Text(verbatim: page?.person.name ?? name))
        .task(id: id) { await load() }
        .watchesDownloads()
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 16) {
            PersonPhoto(url: model.image(page?.person.imageUrl), name: name, size: metrics.personSize * 1.3)
            VStack(alignment: .leading, spacing: 6) {
                if let facts { Text(verbatim: facts).font(.callout).foregroundStyle(Brand.quiet) }
                if let overview = page?.person.overview {
                    Text(verbatim: overview).font(.callout).foregroundStyle(Brand.text).lineLimit(8)
                }
            }
        }
    }

    private var facts: String? {
        guard let person = page?.person else { return nil }
        // A date with no time is midnight UTC; shown in local time it would
        // be the day before anywhere west of Greenwich.
        var style = Date.FormatStyle(date: .long, time: .omitted)
        style.timeZone = .gmt
        let born = person.born.flatMap { try? Date(String($0.prefix(10)), strategy: .iso8601.year().month().day()) }
            .map { String(localized: "Born \($0.formatted(style))") }
        let line = [born, person.birthplace].compactMap { $0 }.joined(separator: " · ")
        return line.isEmpty ? nil : line
    }

    private func load() async {
        guard let client = model.client else { return }
        do {
            page = try await client.person(id)
        } catch is CancellationError {
            return
        } catch {
            problem = error.localizedDescription
        }
    }
}

// MARK: Under a title page

/// Under a movie or show's page: its cast and crew, then for a movie its
/// series and "More like this".
struct TitleExtras: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.discoverMetrics) private var metrics
    let item: ChurnAPI.LibraryItem
    @State private var similar: [SearchResult] = []
    @State private var collection: CollectionResponse.Collection?

    var body: some View {
        VStack(alignment: .leading, spacing: metrics.spacing) {
            CreditsRow(itemId: item.id)
            if let collection {
                TitleRow(title: Text(verbatim: collection.name), results: collection.results)
            }
            TitleRow("More Like This", results: similar)
        }
        .task(id: item.id) {
            guard item.type == .movie, let tmdbId = item.tmdbId, let client = model.client else { return }
            async let s = client.similar(tmdbId: tmdbId)
            async let c = client.collection(tmdbId: tmdbId)
            similar = (try? await s)?.results ?? []
            collection = (try? await c)?.collection
        }
    }
}
