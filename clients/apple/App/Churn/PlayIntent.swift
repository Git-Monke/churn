import AppIntents
import ChurnAPI

/// "Play South Park in Churn". Siri hands over what was said as text; the app
/// opens and plays the closest library title (`AppModel.playSpoken`).
struct PlayInChurnIntent: PlayVideoIntent {
    static let title: LocalizedStringResource = "Play in Churn"
    static let supportedCategories: [VideoCategory] = [.movies, .tv]

    @Parameter(title: "Title")
    var term: String

    @Dependency private var model: AppModel

    @MainActor
    func perform() async throws -> some IntentResult {
        model.playSpoken(term)
        return .result()
    }
}

/// "Search Churn for Paddington": opens Search with what was said, so the
/// library and what Churn could get show together.
@AssistantIntent(schema: .system.search)
struct SearchChurnIntent: ShowInAppSearchResultsIntent {
    static let searchScopes: [StringSearchScope] = [.general]

    var criteria: StringSearchCriteria

    @Dependency private var model: AppModel

    @MainActor
    func perform() async throws -> some IntentResult {
        model.showSearch(criteria.term)
        return .result()
    }
}

/// Phrases Siri knows without setting anything up. Siri asks what to search
/// for when the phrase doesn't say.
struct ChurnShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: SearchChurnIntent(),
                    phrases: ["Search \(.applicationName)",
                              "Search in \(.applicationName)",
                              "Find something in \(.applicationName)"],
                    shortTitle: "Search",
                    systemImageName: "magnifyingglass")
    }
}
