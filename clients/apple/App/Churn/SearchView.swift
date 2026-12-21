import ChurnAPI
import SwiftUI

/// Search: titles in the library first, which play, then titles Churn could get.
struct SearchView: View {
    @Environment(AppModel.self) private var model
    @State private var response: SearchResponse?
    @State private var problem: String?

    private var trimmed: String { model.searchText.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var matches: SearchMatches {
        // Churn's answer for an older query isn't shown against a newer one.
        let results = response?.query == trimmed ? response?.results ?? [] : []
        return SearchMatches(query: trimmed, library: model.library, results: results)
    }

    var body: some View {
        @Bindable var model = model
        let matches = matches
        ScrollView {
            SearchResults {
                if !matches.inLibrary.isEmpty {
                    Shelf("In your library") { ForEach(matches.inLibrary) { PosterCard(item: $0) } }
                }
                if !matches.elsewhere.isEmpty {
                    Shelf("Not in your library") { ForEach(matches.elsewhere) { TitleCard(result: $0) } }
                }
                if let problem {
                    Text(problem).foregroundStyle(.secondary)
                }
                if !trimmed.isEmpty, matches.inLibrary.isEmpty, matches.elsewhere.isEmpty,
                   response?.query == trimmed {
                    ContentUnavailableView.search(text: trimmed)
                }
            }
        }
        .searchable(text: $model.searchText, prompt: Text("Movies and shows"))
        .searchSuggestions {
            ForEach(matches.inLibrary.prefix(5)) { item in
                Text(verbatim: item.name).searchCompletion(item.name)
            }
        }
        .task(id: trimmed) { await search(trimmed) }
        .watchesDownloads()
    }

    private func search(_ text: String) async {
        guard let client = model.client, !text.isEmpty else {
            response = nil
            problem = nil
            return
        }
        // Wait for a pause in typing (or dictation) before asking Churn.
        do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
        do {
            let answer = try await client.search(text)
            guard !Task.isCancelled else { return }
            response = answer
            let down = answer.services.filter { $0.state != "ok" }.map(\.id.localizedCapitalized)
            problem = down.isEmpty ? nil
                : String(localized: "\(down.formatted(.list(type: .and))) didn't answer, so some titles may be missing.")
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            problem = error.localizedDescription
        }
    }
}

/// The keyboard splits Search into two panes. Keep the focus lift and shadow
/// inside the results pane even when the first or last poster is selected.
struct SearchResults<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 56) { content }
            .padding(.horizontal, 80)
    }
}
