@testable import ChurnAPI
import Foundation
import Testing

@Suite struct OnItsWaySummaryTests {
    let now = Date(timeIntervalSince1970: 1_000_000)

    func arrival(_ id: Int, _ title: String, ready: Bool = false, seen: Bool = false) -> Arrival {
        let result = SearchResult(key: "movie:\(id)", kind: .movie, title: title, year: nil, overview: nil,
                                  imageUrl: nil, inLibrary: false, available: false, tmdbId: id, tvdbId: nil,
                                  genres: nil)
        var arrival = Arrival(result, at: now)
        if ready { arrival.readyAt = now }
        arrival.seen = seen
        return arrival
    }

    @Test func nothingMovingIsNothingToShow() {
        let list = [arrival(1, "Asked"), arrival(2, "Here", ready: true)]
        let status: [String: Arrival.Status] = ["movie:1": .notStarted, "movie:2": .ready]
        #expect(OnItsWaySummary.make(list, status: { status[$0.key]! }, now: now) == nil)
    }

    @Test func nearestToDoneFirst() throws {
        let list = [arrival(1, "Queued"), arrival(2, "Slow"), arrival(3, "Fast"), arrival(4, "Importing"),
                    arrival(5, "Finding")]
        let status: [String: Arrival.Status] = [
            "movie:1": .waiting, "movie:2": .downloading(progress: 0.2, secondsLeft: 3600),
            "movie:3": .downloading(progress: 0.5, secondsLeft: 60), "movie:4": .importing,
            "movie:5": .fetching(.finding),
        ]
        let summary = try #require(OnItsWaySummary.make(list, status: { status[$0.key]! }, now: now))
        #expect(summary.items.map(\.title) == ["Importing", "Fast", "Slow"])
        #expect(summary.more == 2)
    }

    @Test func theBarCanMoveOnItsOwn() throws {
        let list = [arrival(1, "Dune")]
        let summary = try #require(OnItsWaySummary.make(
            list, status: { _ in .downloading(progress: 0.25, secondsLeft: 300) }, now: now))
        let item = try #require(summary.lead)
        #expect(item.finishes == now.addingTimeInterval(300))
        // A quarter done with 300 s left: started 100 s ago at this pace.
        #expect(item.started == now.addingTimeInterval(-100))
        #expect(item.progress == 0.25)
    }

    @Test func noTimeLeftMeansNoMovingBar() throws {
        let summary = try #require(OnItsWaySummary.make(
            [arrival(1, "Dune")], status: { _ in .downloading(progress: 0.4, secondsLeft: nil) }, now: now))
        #expect(summary.lead?.finishes == nil)
        #expect(summary.lead?.started == nil)
    }

    @Test func whatJustArrivedNewestFirst() throws {
        var older = arrival(1, "Older", ready: true)
        older.readyAt = now.addingTimeInterval(-60)
        let list = [older, arrival(2, "Newer", ready: true), arrival(3, "Watched", ready: true, seen: true),
                    arrival(4, "Waiting")]
        let summary = try #require(OnItsWaySummary.arrived(list))
        #expect(summary.items.map(\.title) == ["Newer", "Older"])
        #expect(summary.items.allSatisfy { $0.stage == .ready })
        #expect(OnItsWaySummary.arrived([arrival(4, "Waiting")]) == nil)
    }
}
