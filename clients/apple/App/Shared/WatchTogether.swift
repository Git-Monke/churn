import AVFoundation
import ChurnAPI
import Combine
import Foundation
import GroupActivities
import Observation

/// SharePlay: watching a movie or episode together over FaceTime. Everyone
/// plays it from their own Churn sign-in, so everyone needs access to the
/// same Churn; AVKit keeps the players in step (play, pause, seek).
struct WatchTogether: GroupActivity, Hashable {
    static let activityIdentifier = "org.example.churn.watch-together"

    let itemId: String
    let title: String

    var metadata: GroupActivityMetadata {
        var metadata = GroupActivityMetadata()
        metadata.title = title
        metadata.type = .watchTogether
        metadata.supportsContinuationOnTV = true
        return metadata
    }

    /// What this device opens when the group picks this.
    var link: DeepLink { .play(itemId: itemId) }
}

/// Joins SharePlay sessions as they start, opens what the group is watching,
/// and ties each player to the session.
@MainActor @Observable
final class SharePlay {
    static let shared = SharePlay()

    /// The session this device is in, if any.
    private(set) var session: GroupSession<WatchTogether>?
    /// Whether a FaceTime call (or a SharePlay-capable app) is ready for one.
    private(set) var isEligible = false

    @ObservationIgnored private let observer = GroupStateObserver()
    @ObservationIgnored private var listening: Task<Void, Never>?
    @ObservationIgnored private var watching: Set<AnyCancellable> = []
    @ObservationIgnored private var sessionWatching: Set<AnyCancellable> = []
    /// The title this device last opened or played in the session, so each
    /// opens once.
    @ObservationIgnored private var current: String?

    /// Starts listening for sessions; each opens its title with `open`.
    func listen(open: @escaping @MainActor (DeepLink) -> Void) {
        guard listening == nil else { return }
        isEligible = observer.isEligibleForGroupSession
        observer.$isEligibleForGroupSession
            .receive(on: DispatchQueue.main)
            .sink { [weak self] eligible in self?.isEligible = eligible }
            .store(in: &watching)
        listening = Task { [weak self] in
            for await session in WatchTogether.sessions() {
                self?.join(session, open: open)
            }
        }
    }

    /// Offers to watch this together: in a FaceTime call, the group starts it;
    /// otherwise the system offers to start one. The session that starts opens
    /// the title here too, through `listen`.
    func start(_ request: PlayRequest) async {
        _ = try? await WatchTogether(itemId: request.itemId, title: request.title).activate()
    }

    /// Keeps this player in step with the group's, and tells the group when
    /// this device moves on to another title (the next episode, say).
    func coordinate(_ player: AVPlayer, playing request: PlayRequest) {
        guard let session else { return }
        current = request.itemId
        if session.activity.itemId != request.itemId {
            session.activity = WatchTogether(itemId: request.itemId, title: request.title)
        }
        player.playbackCoordinator.coordinateWithSession(session)
    }

    private func join(_ session: GroupSession<WatchTogether>, open: @escaping @MainActor (DeepLink) -> Void) {
        self.session?.leave()
        sessionWatching = []
        current = nil
        self.session = session
        session.$activity
            .receive(on: DispatchQueue.main)
            .sink { [weak self] activity in
                // Each title once: coordinate() sets the activity too.
                guard let self, activity.itemId != current else { return }
                current = activity.itemId
                open(activity.link)
            }
            .store(in: &sessionWatching)
        session.$state
            .receive(on: DispatchQueue.main)
            .sink { [weak self] state in
                if case .invalidated = state, self?.session === session { self?.session = nil }
            }
            .store(in: &sessionWatching)
        session.join()
    }
}
