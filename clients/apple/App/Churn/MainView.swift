import ChurnAPI
import SwiftUI

/// A tab bar across the top. Not the sidebar Apple's TV app uses: on tvOS 26
/// it holds the focus at launch and Resume can't get it (PLAN.md, Navigation).
struct MainView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        TabView(selection: $model.tab) {
            Tab("Home", systemImage: "house", value: .home) { stack(path: $model.homePath) { HomeView() } }
            Tab("Movies", systemImage: "film", value: .movies) { stack { LibraryGrid(kind: .movie) } }
            Tab("Shows", systemImage: "tv", value: .shows) { stack { LibraryGrid(kind: .series) } }
            Tab("Discover", systemImage: "sparkles", value: .discover) { stack { DiscoverView() } }
            Tab(value: .search, role: .search) { stack { SearchView() } }
            Tab(value: AppTab.people) { PeopleView() } label: {
                Label {
                    if let name = model.watching?.name, !name.isEmpty { Text(verbatim: name) } else { Text("Who's watching") }
                } icon: {
                    Image(systemName: "person.crop.circle")
                }
            }
            // An icon, like Search, so seven tabs fit across the screen.
            Tab(value: AppTab.settings) { stack { SettingsView() } } label: {
                Image(systemName: "gear").accessibilityLabel(Text("Settings"))
            }
        }
        .tabViewStyle(.tabBarOnly)
    }

    /// A tab's pages. Home's are in the model, so a Top Shelf link can open one.
    @ViewBuilder
    private func stack(path: Binding<NavigationPath>? = nil, @ViewBuilder _ content: () -> some View) -> some View {
        if let path {
            NavigationStack(path: path) { pages(content()) }
        } else {
            NavigationStack { pages(content()) }
        }
    }

    private func pages(_ root: some View) -> some View {
        root
            .navigationDestination(for: LibraryItem.self) { TitleView(item: $0) }
            .navigationDestination(for: ShowRoute.self) { RequestedShowPage(route: $0) }
            .navigationDestination(for: Route.self) { route in
                switch route {
                case .person(let id, let name): PersonView(id: id, name: name)
                case .learn: LearnView()
                case .subject(let subject): LearnSubjectView(subject: subject)
                case .movie(let result): MoviePreviewView(result: result)
                }
            }
    }
}

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var captions = CaptionsChoice.shared

    var body: some View {
        Form {
            Section("Churn") {
                LabeledContent("Server", value: model.client?.baseURL.absoluteString ?? "–")
                LabeledContent("Watching as", value: model.watching?.name ?? "–")
            }
            Section {
                Toggle("Captions", isOn: captions.binding)
            } header: {
                Text("Playback")
            } footer: {
                Text("In your preferred language when there's a choice. Changing captions while something plays changes them for what plays next too.")
            }
            if let client = model.client { DownloadQualitySection(client: client) }
            if model.user?.isAdmin == true, let base = model.client?.baseURL, let address = WebSettings.shortAddress(for: base) {
                Section {
                    LabeledContent("Churn Settings", value: address)
                } header: {
                    Text("Churn on the Web")
                } footer: {
                    Text("Settings for the whole household, like the TMDB key that finds more from an actor, are changed on the web by an admin, from a phone or computer.")
                }
            }
            Section {
                Button(role: .destructive) { model.signOut() } label: {
                    if let name = model.watching?.name, !name.isEmpty {
                        Text("Remove \(name) from this Apple TV")
                    } else {
                        Text("Unpair this Apple TV")
                    }
                }
            } footer: {
                Text("To revoke it for good, remove it under Paired devices in Churn on the web.")
            }
        }
        .navigationTitle("Settings")
    }
}
