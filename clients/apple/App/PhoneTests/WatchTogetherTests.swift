import ChurnAPI
import Foundation
import GroupActivities
import Testing
@testable import Churn

/// The SharePlay activity: what the group watches, and what each device opens.
@MainActor
@Suite struct WatchTogetherTests {
    private let dune = WatchTogether(itemId: "j1", title: "Dune: Part Two")

    @Test func eachDeviceOpensTheTitleToPlay() {
        #expect(dune.link == .play(itemId: "j1"))
    }

    @Test func facetimeShowsItAsWatchingTogether() {
        #expect(dune.metadata.title == "Dune: Part Two")
        #expect(dune.metadata.type == .watchTogether)
        #expect(dune.metadata.supportsContinuationOnTV)
    }

    @Test func travelsBetweenDevicesIntact() throws {
        let sent = try JSONEncoder().encode(dune)
        #expect(try JSONDecoder().decode(WatchTogether.self, from: sent) == dune)
    }
}
