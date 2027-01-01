import ChurnAPI
import ChurnPlayback
import Foundation
import MediaAccessibility
import SwiftUI

/// The viewer's captions choice on this device, shared by the player and the
/// controls outside it. The system's "Closed Captions + SDH" setting decides
/// until the viewer chooses in Churn.
@MainActor
enum CaptionPreference {
    private static let store: CaptionStore = {
        CloudSettings.onChange { NotificationCenter.default.post(name: changed, object: nil) }
        return CaptionStore(defaults: .standard, cloud: CloudSettings.store)
    }()

    static var current: CaptionSettings {
        get { store.load(systemAlwaysOn: MACaptionAppearanceGetDisplayType(.user) == .alwaysOn) }
        set {
            store.save(newValue)
            NotificationCenter.default.post(name: changed, object: nil)
        }
    }

    static let changed = Notification.Name("churn.captions.changed")

    static func best(_ tracks: [PlaybackSubtitle]) -> PlaybackSubtitle? {
        CaptionPick.best(tracks, wanted: current.language, preferredLanguages: Locale.preferredLanguages)
    }
}

/// The captions setting as SwiftUI state, kept in step with the player and the
/// other controls that change it.
@MainActor @Observable
final class CaptionsChoice {
    static let shared = CaptionsChoice()
    private(set) var on = CaptionPreference.current.on
    @ObservationIgnored private var token: (any NSObjectProtocol)?

    private init() {
        token = NotificationCenter.default.addObserver(forName: CaptionPreference.changed, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { CaptionsChoice.shared.on = CaptionPreference.current.on }
        }
    }

    func set(_ on: Bool) {
        var next = CaptionPreference.current
        next.on = on
        CaptionPreference.current = next
    }

    var binding: Binding<Bool> { Binding(get: { self.on }, set: { self.set($0) }) }
}
