import AppIntents
import ChurnAPI
import CoreSpotlight

// Siri, Shortcuts and Spotlight on iPhone, iPad and Mac. The Apple TV has its
// own (`Churn/PlayIntent.swift`) with the same phrases.

/// A movie or show in the household's library, for Shortcuts and Spotlight.
/// Its id is Jellyfin's, which stays the same for as long as the title is in
/// the library.
struct TitleEntity: AppEntity, IndexedEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Title"
    static let defaultQuery = TitleQuery()

    let id: String
    @Property(title: "Name") var name: String
    @Property(title: "Year") var year: Int?
    let isShow: Bool

    init(_ item: ChurnAPI.LibraryItem) {
        id = item.id
        isShow = item.type == .series
        name = item.name
        year = item.year
    }

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)",
                              subtitle: isShow ? "Show" : "Movie",
                              image: .init(systemName: isShow ? "tv" : "film"))
    }

    var attributeSet: CSSearchableItemAttributeSet {
        let set = defaultAttributeSet
        set.title = name
        set.contentDescription = [isShow ? String(localized: "Show") : String(localized: "Movie"),
                                  year.map(String.init)].compactMap { $0 }.joined(separator: " · ")
        return set
    }
}

struct TitleQuery: EntityStringQuery {
    @Dependency private var model: PhoneModel

    @MainActor
    func entities(for identifiers: [TitleEntity.ID]) async throws -> [TitleEntity] {
        model.library.filter { identifiers.contains($0.id) }.map(TitleEntity.init)
    }

    @MainActor
    func entities(matching string: String) async throws -> [TitleEntity] {
        let wanted = string.trimmingCharacters(in: .whitespaces)
        return model.library.filter { $0.name.localizedStandardContains(wanted) }.map(TitleEntity.init)
    }

    @MainActor
    func suggestedEntities() async throws -> [TitleEntity] {
        // What's in progress first, then the rest of the library.
        let started = model.continueWatching.compactMap { item in
            model.library.first { $0.id == (item.seriesId ?? item.id) }
        }
        let rest = model.library.filter { item in !started.contains(item) }
        return (started + rest).prefix(30).map(TitleEntity.init)
    }
}

/// Opens a title's page: from Spotlight, or a shortcut.
struct OpenTitleIntent: OpenIntent {
    static let title: LocalizedStringResource = "Open Title"
    static var supportedModes: IntentModes { .foreground }

    @Parameter(title: "Title") var target: TitleEntity

    @Dependency private var model: PhoneModel

    @MainActor
    func perform() async throws -> some IntentResult {
        let id = target.id
        model.onceReady {
            if let item = model.library.first(where: { $0.id == id }) { model.destination = .page(item) }
        }
        return .result()
    }
}

/// Plays a title chosen in Shortcuts: a movie from where it was left, a show
/// from its next episode.
struct PlayTitleIntent: AppIntent {
    static let title: LocalizedStringResource = "Play Title"
    static var supportedModes: IntentModes { .foreground }

    @Parameter(title: "Title") var target: TitleEntity

    @Dependency private var model: PhoneModel

    static var parameterSummary: some ParameterSummary { Summary("Play \(\.$target)") }

    @MainActor
    func perform() async throws -> some IntentResult {
        let id = target.id
        model.onceReady {
            if let item = model.library.first(where: { $0.id == id }) { model.playOrOpen(item) }
        }
        return .result()
    }
}

/// "Play South Park in Churn". Siri hands over what was said as text; the
/// app plays the closest library title, as on the Apple TV.
struct PlayInChurnIntent: PlayVideoIntent {
    static let title: LocalizedStringResource = "Play in Churn"
    static let supportedCategories: [VideoCategory] = [.movies, .tv]

    @Parameter(title: "Title")
    var term: String

    @Dependency private var model: PhoneModel

    @MainActor
    func perform() async throws -> some IntentResult {
        model.playSpoken(term)
        return .result()
    }
}

/// "Search Churn for Paddington": Search, with the library and what Churn
/// could get together.
@AppIntent(schema: .system.search)
struct SearchChurnIntent: ShowInAppSearchResultsIntent {
    static let searchScopes: [StringSearchScope] = [.general]

    var criteria: StringSearchCriteria

    @Dependency private var model: PhoneModel

    @MainActor
    func perform() async throws -> some IntentResult {
        model.showSearch(criteria.term)
        return .result()
    }
}

/// What's on its way, and how far along.
struct OpenOnItsWayIntent: AppIntent {
    static let title: LocalizedStringResource = "Open On Its Way"
    static let description = IntentDescription("Shows the movies and shows Churn is getting.")
    static var supportedModes: IntentModes { .foreground }

    @Dependency private var model: PhoneModel

    @MainActor
    func perform() async throws -> some IntentResult {
        model.showOnItsWay()
        return .result()
    }
}

/// Phrases Siri knows without setting anything up.
struct ChurnShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: SearchChurnIntent(),
                    phrases: ["Search \(.applicationName)",
                              "Search in \(.applicationName)",
                              "Find something in \(.applicationName)"],
                    shortTitle: "Search",
                    systemImageName: "magnifyingglass")
        AppShortcut(intent: PlayTitleIntent(),
                    phrases: ["Play \(\.$target) in \(.applicationName)",
                              "Watch \(\.$target) in \(.applicationName)"],
                    shortTitle: "Play",
                    systemImageName: "play.fill")
        AppShortcut(intent: OpenOnItsWayIntent(),
                    phrases: ["What's on its way in \(.applicationName)",
                              "Show On Its Way in \(.applicationName)"],
                    shortTitle: "On Its Way",
                    systemImageName: "shippingbox")
    }
}

/// Keeps Spotlight's copy of the library current: titles that arrive are
/// added, titles that leave are removed. The library is the household's,
/// so it's indexed as it is, for whoever signs in on this device.
@MainActor
final class SpotlightLibrary {
    /// What this launch has indexed; nil until the first index of a launch,
    /// which starts from an empty index so titles removed while the app was
    /// closed don't stay in Spotlight.
    private var indexed: Set<String>?

    func update(_ library: [ChurnAPI.LibraryItem]) async {
        let now = Set(library.map(\.id))
        guard now != indexed else { return }
        let index = CSSearchableIndex.default()
        do {
            if let indexed {
                let gone = indexed.subtracting(now)
                if !gone.isEmpty { try await index.deleteAppEntities(identifiedBy: Array(gone), ofType: TitleEntity.self) }
            } else {
                try await index.deleteAppEntities(ofType: TitleEntity.self)
            }
            try await index.indexAppEntities(library.map(TitleEntity.init))
            indexed = now
        } catch {
            // Tried again from scratch at the next look.
            indexed = nil
        }
    }

    func removeAll() async {
        indexed = nil
        try? await CSSearchableIndex.default().deleteAppEntities(ofType: TitleEntity.self)
    }
}
