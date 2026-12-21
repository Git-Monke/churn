import AppIntents
import ChurnAPI
import SwiftUI

@main
struct ChurnApp: App {
    @State private var model: AppModel

    init() {
        let model = AppModel()
        _model = State(initialValue: model)
        // Siri's PlayInChurnIntent runs in the app and acts on the same model.
        AppDependencyManager.shared.add(dependency: model)
        #if DEBUG
        // Siri isn't in the simulator: launch with CHURN_SPOKEN=<title> to try the same path.
        if let term = ProcessInfo.processInfo.environment["CHURN_SPOKEN"], !term.isEmpty {
            model.playSpoken(term)
        }
        #endif
    }

    var body: some Scene {
        WindowGroup {
            Group {
                if IntroPlayer.preview {
                    ConnectView()
                } else {
                    switch model.phase {
                    case .launching:
                        ProgressView()
                    case .connect, .pairing:
                        ConnectView()
                    case .choosing:
                        PeopleView()
                    case .ready:
                        MainView()
                    }
                }
            }
            .overlay { if model.phase == .ready { ArrivalBanner() } }
            .environment(model)
            .imageCache()
            .task { if !UnitTests.running { await model.start() } }
            .onOpenURL { url in
                if let link = DeepLink(url: url) { model.open(link) }
            }
            // SharePlay: what the group picks opens here (WatchTogether.swift).
            .task { if !UnitTests.running { SharePlay.shared.listen { model.open($0) } } }
            // Presented while anything is playing; going on to the next episode
            // swaps what's inside without closing and reopening the cover.
            .fullScreenCover(isPresented: Binding(get: { model.playing != nil },
                                                  set: { if !$0 { model.playing = nil } })) {
                PlayerHost().environment(model)
            }
        }
    }
}

/// The player for whatever is playing now. A new request is a new player.
private struct PlayerHost: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let request = model.playing {
            PlayerScreen(request: request).id(request)
        }
    }
}
