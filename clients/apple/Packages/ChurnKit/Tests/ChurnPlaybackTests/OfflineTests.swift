import ChurnAPI
@testable import ChurnPlayback
import Foundation
import Testing

/// Each test gets its own directory, so they run in parallel and in any order.
@Suite struct OfflineShelfTests {
    let directory = FileManager.default.temporaryDirectory.appending(path: "offline-\(UUID().uuidString)")

    func item(_ id: String, series: String? = nil, season: Int? = nil, episode: Int? = nil,
              method: String = "hls", position: Int? = nil) throws -> PlaybackItem {
        var json: [String: Any] = ["id": id, "name": "Title \(id)", "type": series == nil ? "Movie" : "Episode",
                                   "streamUrl": "/s/\(id)", "playbackMethod": method, "quality": "medium",
                                   "playSessionId": "ps-\(id)", "mediaSourceId": "ms-\(id)", "subtitles": [Any]()]
        json["seriesName"] = series
        json["seasonNumber"] = season
        json["episodeNumber"] = episode
        json["positionTicks"] = position
        return try JSONDecoder().decode(PlaybackItem.self, from: JSONSerialization.data(withJSONObject: json))
    }

    func title(_ id: String, series: String? = nil, season: Int? = nil, episode: Int? = nil,
               at seconds: Double = 0) throws -> OfflineTitle {
        OfflineTitle(item: try item(id, series: series, season: season, episode: episode),
                     seriesId: series.map { "s-\($0)" }, addedAt: Date(timeIntervalSince1970: seconds))
    }

    @Test func savedTitlesAreThereAfterARelaunch() throws {
        var shelf = OfflineShelf(directory: directory)
        try shelf.add(title("a"))
        try shelf.update("a") {
            $0.state = .ready
            $0.path = "Library/a.movpkg"
            $0.bytes = 1_000
        }
        let reopened = OfflineShelf(directory: directory)
        #expect(reopened.titles.count == 1)
        #expect(reopened.title("a")?.state == .ready)
        #expect(reopened.title("a")?.path == "Library/a.movpkg")
        #expect(reopened.totalBytes == 1_000)
    }

    @Test func aNewTitleStartsDownloadingAtChurnsPosition() throws {
        let saved = OfflineTitle(item: try item("a", position: 600), seriesId: nil, addedAt: .now)
        #expect(saved.state == .downloading(progress: 0))
        #expect(saved.positionTicks == 600)
        #expect(saved.unsent == false)
    }

    @Test func addingAgainReplacesRatherThanDuplicates() throws {
        var shelf = OfflineShelf(directory: directory)
        try shelf.add(title("a"))
        try shelf.update("a") { $0.state = .failed("No space") }
        try shelf.add(title("a"))
        #expect(shelf.titles.count == 1)
        #expect(shelf.title("a")?.state == .downloading(progress: 0))
    }

    @Test func removingForgetsTheTitleAndReturnsIt() throws {
        var shelf = OfflineShelf(directory: directory)
        try shelf.add(title("a"))
        try shelf.add(title("b"))
        let removed = try shelf.remove("a")
        #expect(removed?.id == "a")
        #expect(OfflineShelf(directory: directory).titles.map(\.id) == ["b"])
        #expect(try shelf.remove("missing") == nil)
    }

    @Test func moviesAndShowsAreSeparatedAndOrdered() throws {
        var shelf = OfflineShelf(directory: directory)
        try shelf.add(title("m1", at: 1))
        try shelf.add(title("m2", at: 5))
        try shelf.add(title("e3", series: "Bear", season: 2, episode: 1, at: 2))
        try shelf.add(title("e1", series: "Bear", season: 1, episode: 2, at: 3))
        try shelf.add(title("h1", series: "Horses", season: 1, episode: 1, at: 9))
        #expect(shelf.movies.map(\.id) == ["m2", "m1"])
        #expect(shelf.shows.map(\.name) == ["Horses", "Bear"])
        #expect(shelf.shows[1].episodes.map(\.id) == ["e1", "e3"])
    }

    @Test func playingOfflineIsRememberedUntilChurnHasIt() throws {
        var shelf = OfflineShelf(directory: directory)
        try shelf.add(title("a"))
        try shelf.played("a", positionTicks: 42, sent: false)
        #expect(OfflineShelf(directory: directory).unsent.map(\.id) == ["a"])
        let report = try #require(shelf.title("a")).stopReport
        #expect(report.positionTicks == 42)
        #expect(report.playSessionId == "ps-a")
        #expect(report.isPaused)
        try shelf.played("a", positionTicks: 50, sent: true)
        #expect(shelf.unsent.isEmpty)
        #expect(shelf.title("a")?.positionTicks == 50)
    }

    @Test func downloadsWithoutATaskAfterARelaunchFail() throws {
        var shelf = OfflineShelf(directory: directory)
        try shelf.add(title("running"))
        try shelf.add(title("lost"))
        try shelf.add(title("done"))
        try shelf.update("done") { $0.state = .ready }
        try shelf.failInterrupted(running: ["running"], message: "Stopped")
        #expect(shelf.title("running")?.state == .downloading(progress: 0))
        #expect(shelf.title("lost")?.state == .failed("Stopped"))
        #expect(shelf.title("done")?.state == .ready)
    }

    @Test func aDamagedListStartsEmpty() throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Data("not json".utf8).write(to: directory.appending(path: "offline.json"))
        #expect(OfflineShelf(directory: directory).titles.isEmpty)
    }
}

@Suite struct OfflineStartTests {
    func title(position: Int, unsent: Bool) throws -> OfflineTitle {
        let json: [String: Any] = ["id": "a", "name": "A", "type": "Movie", "streamUrl": "/s", "playbackMethod": "direct",
                                   "quality": "max", "subtitles": [Any]()]
        var title = OfflineTitle(item: try JSONDecoder().decode(PlaybackItem.self, from: JSONSerialization.data(withJSONObject: json)),
                                 seriesId: nil, addedAt: .now)
        title.positionTicks = position
        title.unsent = unsent
        return title
    }

    @Test func churnWinsWhenItHasHeardEverything() throws {
        // Watched further on the TV since the download.
        #expect(OfflineStart.positionTicks(local: try title(position: 10, unsent: false), churn: 90) == 90)
    }

    @Test func thisDeviceWinsWhileItOwesChurnAPosition() throws {
        #expect(OfflineStart.positionTicks(local: try title(position: 70, unsent: true), churn: 20) == 70)
    }

    @Test func withoutChurnTheLocalPositionIsUsed() throws {
        #expect(OfflineStart.positionTicks(local: try title(position: 30, unsent: false), churn: nil) == 30)
    }
}
