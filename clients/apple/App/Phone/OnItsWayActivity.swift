import ActivityKit
import ChurnAPI
import UIKit

/// Starts, updates and ends the On Its Way Live Activity from what the app
/// knows. A Live Activity can only start while the app is open; after that
/// the app updates it whenever it looks (open, or in a background check),
/// and Churn updates it through Apple's push service in between, using the
/// push token handed to it through `tokenChanged`.
@MainActor
final class OnItsWayActivity {
    static let shared = OnItsWayActivity()

    /// Called with each push token the running activity is given, to hand to Churn.
    var tokenChanged: @Sendable (Data) async -> Void = { _ in }

    private var shown: OnItsWaySummary?
    private var watching: Task<Void, Never>?

    /// An ended activity stays in `activities` while it is still on the Lock
    /// Screen; only one that is live counts as running.
    private nonisolated static var live: [Activity<OnItsWayAttributes>] {
        Activity<OnItsWayAttributes>.activities.filter { $0.activityState == .active || $0.activityState == .stale }
    }

    private var running: Bool { !Self.live.isEmpty }

    /// - Parameters:
    ///   - moving: what is on its way now; nil ends the activity.
    ///   - arrived: what just arrived, shown for a while after the end.
    func show(_ moving: OnItsWaySummary?, arrived: OnItsWaySummary?) async {
        guard let moving else {
            shown = nil
            guard running else { return }
            if let arrived {
                await Self.end(ActivityContent(state: arrived, staleDate: nil),
                               .after(.now.addingTimeInterval(3600)))
            } else {
                await Self.end(nil, .immediate)
            }
            return
        }
        // After a relaunch, an activity started earlier still needs its token watched.
        if running, watching == nil { watchToken() }
        if let shown, Self.close(shown, moving) { return }
        // Shown as out of date if no update comes for a while after it should have finished.
        let stale = (moving.lead?.finishes ?? .now).addingTimeInterval(30 * 60)
        let content = ActivityContent(state: moving, staleDate: max(stale, .now.addingTimeInterval(30 * 60)))
        if running {
            await Self.update(content)
            shown = moving
        } else if ActivityAuthorizationInfo().areActivitiesEnabled,
                  UIApplication.shared.applicationState == .active,
                  await Self.dismissEnded(),
                  (try? Activity.request(attributes: OnItsWayAttributes(), content: content, pushType: .token)) != nil {
            shown = moving
            watchToken()
        }
    }

    func endAll() async {
        shown = nil
        watching?.cancel()
        watching = nil
        await Self.end(nil, .immediate)
    }

    private func watchToken() {
        watching?.cancel()
        let tokenChanged = tokenChanged
        watching = Task.detached { await Self.watchToken(tokenChanged) }
    }

    // Off the main actor, like update and end. Each new token goes to Churn;
    // the loop ends with the activity.
    private nonisolated static func watchToken(_ tokenChanged: @Sendable (Data) async -> Void) async {
        guard let activity = live.first else { return }
        for await token in activity.pushTokenUpdates {
            guard !Task.isCancelled else { return }
            await tokenChanged(token)
        }
    }

    // Off the main actor: an Activity can't be handed across from it.
    private nonisolated static func update(_ content: ActivityContent<OnItsWaySummary>) async {
        for activity in live { await activity.update(content) }
    }

    /// Takes an ended activity's "arrived" off the Lock Screen before a new
    /// one starts in its place. Always true, to sit in a condition.
    private nonisolated static func dismissEnded() async -> Bool {
        for activity in Activity<OnItsWayAttributes>.activities where activity.activityState == .ended {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
        return true
    }

    private nonisolated static func end(_ content: ActivityContent<OnItsWaySummary>?,
                                        _ policy: ActivityUIDismissalPolicy) async {
        for activity in Activity<OnItsWayAttributes>.activities { await activity.end(content, dismissalPolicy: policy) }
    }

    /// Not worth an update: same titles at the same stages, and estimates
    /// that moved by less than a minute (the bars move on their own).
    static func close(_ a: OnItsWaySummary, _ b: OnItsWaySummary) -> Bool {
        guard a.more == b.more, a.items.count == b.items.count else { return false }
        return zip(a.items, b.items).allSatisfy { x, y in
            x.key == y.key && x.stage == y.stage
                && abs((x.progress ?? 0) - (y.progress ?? 0)) < 0.05
                && near(x.finishes, y.finishes) && near(x.started, y.started)
        }
    }

    static func near(_ a: Date?, _ b: Date?) -> Bool {
        switch (a, b) {
        case (nil, nil): true
        case let (a?, b?): abs(a.timeIntervalSince(b)) < 60
        default: false
        }
    }
}
