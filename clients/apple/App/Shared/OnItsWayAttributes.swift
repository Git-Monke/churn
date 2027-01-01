import ActivityKit
import ChurnAPI

/// The iPhone's Live Activity: what is on its way, on the Lock Screen and in
/// the Dynamic Island. The app updates it while it runs (and when iOS lets it
/// look in the background); between updates the bars and times move on
/// their own from the estimated finish.
struct OnItsWayAttributes: ActivityAttributes {
    typealias ContentState = OnItsWaySummary
}
