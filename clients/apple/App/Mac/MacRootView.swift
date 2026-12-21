import ChurnAPI
import SwiftUI

/// Signing in, or the library once signed in.
struct MacRootView: View {
    @Environment(PhoneModel.self) private var model

    var body: some View {
        Group {
            if model.phase == .ready {
                MacMainView()
                    .signsInWaitingDevices()
            } else {
                MacSignInView()
            }
        }
        .animation(.smooth, value: model.phase)
    }
}

/// Finding Churn and signing in by pairing, as on iPhone: the intro once,
/// then Churn's one-step passkey page in a sheet.
struct MacSignInView: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var intro = IntroPlayer()
    @State private var approval = WebApproval()

    var body: some View {
        ZStack {
            StirredBackdrop(stirredAt: intro.stirredAt, reduceMotion: reduceMotion)
                .ignoresSafeArea()
            VStack(spacing: 28) {
                Spacer()
                Wordmark(gathered: intro.stage >= .letters ? 1 : 0, still: reduceMotion, size: 80)
                Text("Your movies and shows, and new ones on the way.")
                    .font(.title3)
                    .foregroundStyle(Brand.peach.opacity(0.75))
                    .opacity(intro.stage >= .rising ? 1 : 0)
                Spacer()
                step
                    .frame(maxWidth: 380)
                    .opacity(intro.stage >= .done ? 1 : 0)
                    .animation(.smooth, value: model.phase)
                Spacer().frame(height: 40)
            }
            .padding(32)
        }
        .frame(minWidth: 560, minHeight: 480)
        .contentShape(.rect)
        .onTapGesture { intro.skip() }
        .onKeyPress { _ in
            guard intro.playing else { return .ignored }
            intro.skip()
            return .handled
        }
        .onAppear { intro.play(reduceMotion: reduceMotion) }
    }

    @ViewBuilder private var step: some View {
        VStack(spacing: 14) {
            if let message = model.message {
                Label(message, systemImage: "exclamationmark.circle")
                    .foregroundStyle(.orange)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            switch model.phase {
            case .launching, .finding, .ready:
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small)
                    Text("Looking for Churn…").foregroundStyle(.secondary)
                }
            case .address:
                AddressForm()
            case let .signIn(url):
                signIn(url, waiting: false)
            case let .approving(url):
                signIn(url, waiting: true)
                Text("Continue in Churn's page to finish.")
                    .font(.callout).foregroundStyle(.secondary)
            case let .waitingForPhone(_, code):
                WaitingForPhoneView(code: code)
            }
        }
    }

    private func signIn(_ url: URL, waiting: Bool) -> some View {
        VStack(spacing: 12) {
            Button {
                model.signIn(presenting: approval)
            } label: {
                Group {
                    if waiting {
                        ProgressView().controlSize(.small)
                    } else {
                        Label("Sign In with Passkey", systemImage: "person.badge.key.fill")
                    }
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.glassProminent)
            .tint(Brand.peach)
            .foregroundStyle(Brand.night)
            .controlSize(.extraLarge)
            .keyboardShortcut(.defaultAction)
            .disabled(waiting)
            // No passkey on this Mac: the person's iPhone signs it in instead.
            Button {
                model.signInFromPhone()
            } label: {
                Label("Sign In with iPhone", systemImage: "iphone").frame(maxWidth: .infinity)
            }
            .buttonStyle(.glass)
            .controlSize(.extraLarge)
            .disabled(waiting)
            HStack(spacing: 4) {
                Image(systemName: "server.rack").imageScale(.small)
                Text(verbatim: url.host() ?? url.absoluteString)
                Text(verbatim: "·")
                Button("Change") { model.changeServer() }
                    .buttonStyle(.link)
                    .disabled(waiting)
            }
            .font(.callout)
            .foregroundStyle(.secondary)
        }
    }
}

/// Where Churn is, when it wasn't found by itself.
private struct AddressForm: View {
    @Environment(PhoneModel.self) private var model

    var body: some View {
        @Bindable var model = model
        VStack(alignment: .leading, spacing: 10) {
            Text("Where is your Churn?").font(.headline)
            TextField("churn.example.net", text: $model.address)
                .textFieldStyle(.roundedBorder)
                .controlSize(.large)
                .autocorrectionDisabled()
                .onSubmit { Task { await model.connect() } }
            Text("The address you open Churn at in Safari. On a tailnet, “churn” is usually enough.")
                .font(.callout).foregroundStyle(.secondary)
            Button {
                Task { await model.connect() }
            } label: {
                Text("Continue").frame(maxWidth: .infinity)
            }
            .buttonStyle(.glassProminent)
            .tint(Brand.peach)
            .foregroundStyle(Brand.night)
            .controlSize(.extraLarge)
            .keyboardShortcut(.defaultAction)
            .disabled(model.address.trimmingCharacters(in: .whitespaces).isEmpty)
        }
    }
}

/// Signed in: a sidebar of sections, and the section in the window.
struct MacMainView: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.appearsActive) private var appearsActive
    @State private var navigator = MacNavigator()
    private let notifications = ReadyNotifications.shared

    var body: some View {
        NavigationSplitView {
            List(selection: $navigator.section) {
                Section {
                    row(.home)
                    row(.discover)
                    row(.onItsWay).badge(model.activeCount)
                    row(.find)
                }
                Section("Library") {
                    row(.movies)
                    row(.shows)
                }
            }
            .navigationSplitViewColumnWidth(min: 180, ideal: 210)
            // Who is signed in, at the foot of the sidebar.
            .safeAreaInset(edge: .bottom, spacing: 0) { MacAccountFooter() }
        } detail: {
            NavigationStack(path: navigator.path(for: navigator.current)) {
                page(navigator.current)
                    .opensPages()
            }
            // Each section keeps its own pages.
            .id(navigator.current)
        }
        .searchable(text: $navigator.query, placement: .toolbar, prompt: Text("Movies and shows"))
        .onSubmit(of: .search) { navigator.show(.find) }
        .onChange(of: navigator.query) { _, query in
            if !query.isEmpty, navigator.current != .find { navigator.show(.find) }
        }
        .focusedSceneValue(\.navigator, navigator)
        .environment(navigator)
        .frame(minWidth: 760, minHeight: 500)
        // What a link, Siri, Spotlight or Handoff asked for, in the front window.
        .onChange(of: model.destination, initial: true) { takeDestination() }
        .onChange(of: appearsActive) { _, active in
            takeDestination()
            // Back in front: show what changed meanwhile.
            if active { Task { await model.becameActive() } }
        }
        .playsRequests()
        .onChange(of: notifications.opened, initial: true) { _, key in
            guard key != nil else { return }
            navigator.show(.onItsWay)
            notifications.opened = nil
        }
        .onChange(of: navigator.current, initial: true) { _, section in
            if section == .onItsWay { notifications.clear() }
        }
        .onOpenURL { url in
            if let link = DeepLink(url: url) { model.open(link) }
            else if url.scheme == DeepLink.scheme, url.host() == "on-its-way" { navigator.show(.onItsWay) }
        }
        // SharePlay: what the group picks opens here (WatchTogether.swift).
        .task { if !UnitTests.running { SharePlay.shared.listen { model.open($0) } } }
        // A title dragged in from another window, or a churn:// link from anywhere.
        .dropDestination(for: URL.self) { urls, _ in
            guard let link = urls.lazy.compactMap(DeepLink.init(url:)).first else { return false }
            model.open(link)
            return true
        }
        .onContinueUserActivity(ChurnActivity.titleType) { model.continueActivity(type: $0.activityType, userInfo: $0.userInfo) }
        .onContinueUserActivity(ChurnActivity.watchingType) { model.continueActivity(type: $0.activityType, userInfo: $0.userInfo) }
    }

    private func takeDestination() {
        // The front window goes there; with Churn in the background (Siri,
        // Spotlight), whichever window sees it first.
        guard appearsActive || !NSApp.isActive, let destination = model.destination else { return }
        navigator.go(destination)
        model.destination = nil
    }

    private func row(_ section: MacNavigator.Section) -> some View {
        Label(String(localized: section.title), systemImage: section.symbol).tag(section)
    }

    @ViewBuilder private func page(_ section: MacNavigator.Section) -> some View {
        switch section {
        case .home: MacHomePage()
        case .discover: DiscoverPage()
        case .movies: MacLibraryPage(kind: .movie)
        case .shows: MacLibraryPage(kind: .series)
        case .onItsWay: MacOnItsWayPage()
        case .find: MacFindPage()
        }
    }
}

extension View {
    /// Opens a player window for what the model was asked to play. The first
    /// window to see the request takes it, so two windows don't both open one.
    func playsRequests() -> some View { modifier(PlaysRequests()) }
}

private struct PlaysRequests: ViewModifier {
    @Environment(PhoneModel.self) private var model
    @Environment(\.openWindow) private var openWindow

    func body(content: Content) -> some View {
        content.onChange(of: model.playing, initial: true) { take() }
    }

    private func take() {
        guard let request = model.playing else { return }
        openWindow(id: "player", value: request)
        model.playing = nil
    }
}

/// The foot of the sidebar: who is signed in and to which Churn. A click
/// opens a menu with Settings and Sign Out.
struct MacAccountFooter: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.openSettings) private var openSettings

    private var name: String { model.user?.name ?? String(localized: "Signed In") }
    private var host: String? { model.client?.baseURL.host() }

    var body: some View {
        Menu {
            Button("Settings…", systemImage: "gearshape") { openSettings() }
            Divider()
            Button("Sign Out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                model.signOut()
            }
        } label: {
            HStack(spacing: 10) {
                Text(verbatim: String(name.prefix(1)).uppercased())
                    .font(.headline)
                    .foregroundStyle(Brand.onAccent)
                    .frame(width: 30, height: 30)
                    .background(Brand.accent, in: .circle)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: name).font(.callout.weight(.semibold)).lineLimit(1)
                    if let host {
                        Text(verbatim: host).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.caption).foregroundStyle(.secondary)
            }
            .contentShape(.rect)
            // One control for VoiceOver, not one per piece.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text("Account: \(name)"))
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .overlay(alignment: .top) { Divider() }
        .help("Account")
    }
}
