import AppIntents
import ChurnAPI
import SwiftUI
import UserNotifications

/// Churn for Mac: the iPhone and iPad app's model (`PhoneModel`) and ChurnKit,
/// in Mac windows. A sidebar window to browse and find, a window per title
/// or player when wanted, Settings, the menu bar's commands, and On Its Way
/// in the menu bar while something is on its way.
@main
struct MacApp: App {
    @NSApplicationDelegateAdaptor(MacAppDelegate.self) private var appDelegate
    @State private var model: PhoneModel
    @AppStorage("showOnItsWayInMenuBar") private var showInMenuBar = true

    init() {
        let model = PhoneModel()
        _model = State(initialValue: model)
        // Siri, Shortcuts and Spotlight reach the app through the same model.
        AppDependencyManager.shared.add(dependency: model)
        guard !UnitTests.running else { return }
        Task { @MainActor in
            await model.start()
            // Download progress and arrivals, for as long as the app runs:
            // the menu bar and notifications keep up with no window open.
            while !Task.isCancelled {
                if model.phase == .ready { await model.refreshDownloads() }
                try? await Task.sleep(for: .seconds(10))
            }
        }
    }

    var body: some Scene {
        WindowGroup("Churn", id: "main") {
            MacRootView()
                .environment(model)
                .tint(Brand.accent)
                .preferredColorScheme(.dark)
        }
        .defaultSize(width: 1180, height: 760)
        .commands { MacCommands(model: model) }

        // A title in a window of its own: Open in New Window, or a ⌘-click.
        WindowGroup("Title", id: "title", for: String.self) { $itemId in
            MacTitleWindow(itemId: itemId)
                .environment(model)
                .tint(Brand.accent)
                .preferredColorScheme(.dark)
        }
        .defaultSize(width: 900, height: 700)
        .handlesExternalEvents(matching: [])
        // Opened from a title, not from File ▸ New.
        .commandsRemoved()

        // The player, one window per title playing.
        WindowGroup("Player", id: "player", for: PlayRequest.self) { $request in
            if let request {
                MacPlayerWindow(request: request)
                    .environment(model)
                    .preferredColorScheme(.dark)
            }
        }
        .defaultSize(width: 1280, height: 720)
        .windowStyle(.hiddenTitleBar)
        .windowBackgroundDragBehavior(.enabled)
        .handlesExternalEvents(matching: [])
        .commandsRemoved()

        Settings {
            MacSettings()
                .environment(model)
                .tint(Brand.accent)
        }

        // Like a Live Activity: there while something is on its way.
        MenuBarExtra(isInserted: Binding(
            get: { showInMenuBar && model.phase == .ready && model.activeCount > 0 },
            set: { if !$0 { showInMenuBar = false } })) {
            MenuBarOnItsWay()
                .environment(model)
                .tint(Brand.accent)
        } label: {
            Label("On Its Way", systemImage: "shippingbox")
        }
        .menuBarExtraStyle(.window)
    }
}

/// The menu bar's commands for the front window.
struct MacCommands: Commands {
    let model: PhoneModel
    @FocusedValue(\.navigator) private var navigator
    @Environment(\.openWindow) private var openWindow

    var body: some Commands {
        SidebarCommands()
        ToolbarCommands()
        CommandGroup(after: .appSettings) {
            Button("Sign Out of Churn") { model.signOut() }
                .disabled(model.phase != .ready)
        }
        CommandGroup(after: .toolbar) {
            Button("Refresh") { Task { await model.refresh() } }
                .keyboardShortcut("r")
                .disabled(model.phase != .ready)
        }
        CommandGroup(after: .textEditing) {
            Button("Find Something New…") { navigator?.show(.find) }
                .keyboardShortcut("f")
                .disabled(navigator == nil || model.phase != .ready)
        }
        CommandMenu("Go") {
            ForEach(MacNavigator.Section.allCases) { section in
                Button(String(localized: section.title)) { navigator?.show(section) }
                    .keyboardShortcut(section.key)
            }
            .disabled(navigator == nil || model.phase != .ready)
            Divider()
            Button("Back to Top") { navigator?.popToTop() }
                .keyboardShortcut(.upArrow, modifiers: [.command, .shift])
                .disabled(navigator == nil)
        }
    }
}

/// Sets the notification delegate before launch finishes, so a click on a
/// "ready to watch" notice that launches the app is heard.
final class MacAppDelegate: NSObject, NSApplicationDelegate {
    func applicationWillFinishLaunching(_ notification: Notification) {
        guard !UnitTests.running else { return }
        UNUserNotificationCenter.current().delegate = ReadyNotifications.shared
    }

    func application(_ application: NSApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        RemotePush.shared.received(deviceToken)
    }

    /// Closing the last window leaves Churn running, for the menu bar and
    /// notifications, as Music and TV do.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
}
