import ChurnAPI
import SwiftUI

/// Search shows the library first, followed by movies and shows available to request.
struct FindView: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.screenLayout) private var layout
    /// Set by On its way's Find Something New: put the cursor in the field.
    @Binding var focusSearch: Bool
    @FocusState private var searchFocused: Bool
    /// What's in the field; Siri's "Search Churn for…" fills it too.
    @Binding var query: String
    @State private var response: SearchResponse?
    @State private var problem: String?

    private var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var matches: SearchMatches {
        // Churn's answer for an older query isn't shown against a newer one.
        let results = response?.query == trimmed ? response?.results ?? [] : []
        return SearchMatches(query: trimmed, library: model.library, results: results)
    }

    var body: some View {
        let matches = matches
        NavigationStack {
            Group {
                if trimmed.isEmpty {
                    ContentUnavailableView {
                        Label("Find Something New", systemImage: "sparkle.magnifyingglass")
                    } description: {
                        Text("Tap a movie to preview it or a show to choose seasons and episodes.")
                    }
                } else {
                    results(matches)
                }
            }
            .navigationTitle("Search")
            .opensPages()
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { AccountMenu() }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always),
                        prompt: Text("Movies and shows"))
            .searchFocused($searchFocused)
            // The keyboard's Search key puts the keyboard away, so all the
            // results show; they appear as you type anyway.
            .onSubmit(of: .search) { searchFocused = false }
        }
        .onChange(of: focusSearch, initial: true) { _, wanted in
            guard wanted else { return }
            searchFocused = true
            focusSearch = false
        }
        .task(id: trimmed) { await search(trimmed) }
    }

    /// What was found: the library first, then titles Churn can get.
    private func results(_ matches: SearchMatches) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                if !matches.inLibrary.isEmpty {
                    VStack(alignment: .leading, spacing: 12) {
                        ShelfTitle("In Your Library")
                        LazyVGrid(columns: layout.gridColumns, spacing: layout.gridSpacing.down) {
                            ForEach(matches.inLibrary) { LibraryCard(item: $0) }
                        }
                    }
                }
                if !matches.elsewhere.isEmpty {
                    VStack(alignment: .leading, spacing: 12) {
                        ShelfTitle("Get Something New")
                        LazyVGrid(columns: layout.gridColumns, spacing: layout.gridSpacing.down) {
                            ForEach(matches.elsewhere) { ResultCard(result: $0) }
                        }
                    }
                }
                if let problem {
                    Label(problem, systemImage: "exclamationmark.triangle")
                        .font(.footnote).foregroundStyle(Brand.quiet)
                }
            }
            .padding(.horizontal, layout.margin)
            .padding(.bottom, 24)
        }
        .scrollDismissesKeyboard(.immediately)
        .overlay {
            if response?.query == trimmed, matches.inLibrary.isEmpty, matches.elsewhere.isEmpty, problem == nil {
                ContentUnavailableView.search(text: trimmed)
            } else if response?.query != trimmed, matches.inLibrary.isEmpty {
                ProgressView()
            }
        }
    }

    private func search(_ text: String) async {
        guard let client = model.client, !text.isEmpty else {
            response = nil
            problem = nil
            return
        }
        // Wait for a pause in typing before asking Churn.
        do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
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

/// A title the household has, opening its page to play it.
struct LibraryCard: View {
    @Environment(PhoneModel.self) private var model
    let item: ChurnAPI.LibraryItem

    var body: some View {
        NavigationLink(value: Page.title(item)) {
            PosterCard(url: model.image(item.imageUrl) ?? model.image(item.id, width: 300), title: item.name,
                       symbol: item.type == .movie ? "film" : "tv", status: nil) {
                Text(item.year.map(String.init) ?? "").foregroundStyle(Brand.quiet)
            }
        }
        .buttonStyle(.plain)
        .hoverEffect(.highlight)
        .libraryContextMenu(item)
        .accessibilityElement(children: .combine)
    }
}

/// Who is signed in, and signing out.
struct AccountMenu: View {
    @Environment(PhoneModel.self) private var model
    @State private var showingSettings = false
    @AppStorage("streamingQuality") private var streamingQuality = PlaybackQuality.max.rawValue

    var body: some View {
        Menu {
            if let user = model.user {
                Text(verbatim: user.name)
            }
            if let host = model.client?.baseURL.host() {
                Text(verbatim: host)
            }
            Picker("Quality", systemImage: "slider.horizontal.3", selection: $streamingQuality) {
                ForEach(PlaybackQuality.allCases, id: \.rawValue) { quality in
                    Text(quality.label).tag(quality.rawValue)
                }
            }
            Toggle("Captions", systemImage: "captions.bubble", isOn: CaptionsChoice.shared.binding)
            Button("Settings…", systemImage: "gearshape") { showingSettings = true }
            Button("Sign Out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                model.signOut()
            }
        } label: {
            Image(systemName: "person.crop.circle")
                .accessibilityLabel(Text("Account"))
        }
        .sheet(isPresented: $showingSettings) { PhoneSettings() }
    }
}
