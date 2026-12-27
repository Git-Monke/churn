import ChurnAPI
import SwiftUI

/// All the household's movies, or all its shows, in a grid. On a large
/// screen these sit under Library in the sidebar, as in Apple's TV app; a
/// phone reaches the same titles from Home's shelves.
struct LibraryView: View {
    enum Kind { case movies, shows }

    @Environment(PhoneModel.self) private var model
    @Environment(\.screenLayout) private var layout
    let kind: Kind

    private var items: [ChurnAPI.LibraryItem] { kind == .movies ? model.movies : model.shows }

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVGrid(columns: layout.gridColumns, spacing: layout.gridSpacing.down) {
                    ForEach(items) { LibraryCard(item: $0) }
                }
                .padding(.horizontal, layout.margin)
                .padding(.bottom, 24)
            }
            .overlay {
                if items.isEmpty {
                    ContentUnavailableView(kind == .movies ? "No Movies Yet" : "No Shows Yet",
                                           systemImage: kind == .movies ? "film" : "tv",
                                           description: Text("They appear here once they're in Churn's library."))
                }
            }
            .refreshable { await model.refresh() }
            .navigationTitle(kind == .movies ? "Movies" : "Shows")
            .opensPages()
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { AccountMenu() }
            }
        }
    }
}
