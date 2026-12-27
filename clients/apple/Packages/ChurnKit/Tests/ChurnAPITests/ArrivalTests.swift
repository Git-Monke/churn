import Foundation
import Testing
@testable import ChurnAPI

private func result(_ kind: SearchResult.Kind = .movie, id: Int = 1, title: String = "Dune") -> SearchResult {
    SearchResult(key: kind == .movie ? "movie:\(id)" : "series:\(id)", kind: kind, title: title, year: 2021,
                 overview: nil, imageUrl: nil, inLibrary: false, available: false,
                 tmdbId: kind == .movie ? id : nil, tvdbId: kind == .series ? id : nil, genres: nil)
}

private func download(_ status: Download.Status, _ progress: Double = 0) -> Download {
    Download(key: "d", kind: .movie, title: "Dune", year: 2021, imageUrl: nil, tmdbId: 1, tvdbId: nil, status: status, progress: progress, timeLeft: "00:12:30")
}

private let day: TimeInterval = 86_400
private let t0 = Date(timeIntervalSince1970: 1_796_000_000)

@Suite struct ArrivalStatus {
    private let movie = Arrival(result(), at: t0)

    @Test func inTheLibraryAndNotDownloadingIsReady() {
        var failed = movie
        failed.problem = .failed("x")
        #expect(failed.status(step: nil, download: nil, inLibrary: true) == .ready)
    }

    @Test func aNewEpisodeDownloadingForAShowWeHaveShowsProgress() {
        #expect(movie.status(step: nil, download: download(.downloading, 50), inLibrary: true)
                == .downloading(progress: 0.5, secondsLeft: 750))
    }

    @Test func onDiskButNotInTheLibraryYetIsBeingAdded() {
        var onDisk = movie
        onDisk.imported = true
        #expect(onDisk.status(step: nil, download: nil, inLibrary: false) == .importing)
    }

    @Test func whatTheAppIsDoingComesBeforeChurnsDownload() {
        #expect(movie.status(step: .starting, download: nil, inLibrary: false) == .fetching(.starting))
    }

    @Test func aDownloadShowsItsProgress() {
        #expect(movie.status(step: nil, download: download(.downloading, 42), inLibrary: false)
                == .downloading(progress: 0.42, secondsLeft: 750))
        #expect(movie.status(step: nil, download: download(.queued), inLibrary: false) == .waiting)
        #expect(movie.status(step: nil, download: download(.importing, 100), inLibrary: false) == .importing)
        #expect(movie.status(step: nil, download: download(.warning), inLibrary: false) == .attention)
    }

    @Test func readsChurnsTimeLeft() {
        #expect(Download.seconds(fromClock: "01:02:03") == 3723)
        #expect(Download.seconds(fromClock: "soon") == nil)
    }

    @Test func aProblemCanBeRetried() {
        var stuck = movie
        stuck.problem = .noCopy("No indexer returned a usable release.")
        let status = stuck.status(step: nil, download: nil, inLibrary: false)
        #expect(status == .noCopy("No indexer returned a usable release."))
        #expect(status.canRetry)
    }

    @Test func aMovieNobodyStartedSaysSo() {
        var started = movie
        #expect(movie.status(step: nil, download: nil, inLibrary: false) == .notStarted)
        #expect(movie.status(step: nil, download: nil, inLibrary: false).canRetry)
        started.started = true
        #expect(started.status(step: nil, download: nil, inLibrary: false) == .starting)
    }

    @Test func aShowIsRequestedUntilSeasonsArePicked() {
        let show = Arrival(result(.series, id: 9), at: t0)
        #expect(show.status(step: nil, download: nil, inLibrary: false) == .requested)
    }
}

@Suite struct ArrivalLists {
    @Test func askingAgainMovesItToTheFrontAndClearsTheProblem() {
        var list = ArrivalList()
        list.add(result(id: 1), at: t0)
        list.add(result(id: 2), at: t0)
        list.update("movie:1") { $0.problem = .failed("x") }
        list.add(result(id: 1), at: t0 + 60)
        #expect(list.items.map(\.key) == ["movie:1", "movie:2"])
        #expect(list["movie:1"]?.problem == nil)
    }

    @Test func arrivingIsReportedOnce() {
        var list = ArrivalList()
        list.add(result(id: 1), at: t0)
        list.add(result(id: 2), at: t0)
        let first = list.arrived({ $0.tmdbId == 1 }, at: t0 + day)
        #expect(first.map(\.key) == ["movie:1"])
        #expect(list.arrived({ $0.tmdbId == 1 }, at: t0 + 2 * day).isEmpty)
        #expect(list.unseenReady.map(\.key) == ["movie:1"])
    }

    @Test func pruningDropsWatchedAndOldTitles() {
        var list = ArrivalList()
        list.add(result(id: 1), at: t0)                    // ready, watched
        list.add(result(id: 2), at: t0)                    // ready four days ago
        list.add(result(id: 3), at: t0)                    // ready yesterday
        list.add(result(id: 4), at: t0 - 31 * day)         // never arrived
        list.add(result(id: 5), at: t0 - 2 * day)          // still on its way
        list.arrived({ [1, 2].contains($0.tmdbId) }, at: t0 - 4 * day)
        list.arrived({ $0.tmdbId == 3 }, at: t0 - day)
        list.update("movie:1") { $0.seen = true }
        list.prune(at: t0)
        #expect(Set(list.items.map(\.key)) == ["movie:3", "movie:5"])
    }

    private func requested(_ json: String) throws -> [RequestedItem] {
        try JSONDecoder().decode(RequestedResponse.self, from: Data(#"{"items":[\#(json)]}"#.utf8)).items
    }

    private func downloads(_ json: String) throws -> [Download] {
        try JSONDecoder().decode(ActivityResponse.self, from: Data(#"{"items":[\#(json)]}"#.utf8)).items
    }

    @Test func showsEverythingChurnIsGettingWhoeverAskedForIt() throws {
        let asked = try requested(#"""
          {"kind":"movie","arrId":1,"title":"Mine","tmdbId":11,"available":false,"addedBy":{"id":"me","name":"Me"}},
          {"kind":"movie","arrId":2,"title":"Theirs","tmdbId":12,"available":false,"addedBy":{"id":"you","name":"You"}},
          {"kind":"movie","arrId":3,"title":"On disk","tmdbId":13,"available":true},
          {"kind":"series","arrId":4,"title":"Show we have","tvdbId":14,"available":false}
        """#)
        let getting = try downloads(#"""
          {"key":"a","kind":"series","title":"Show we have","tvdbId":14,"status":"downloading","progress":40},
          {"key":"b","kind":"movie","title":"Mine","tmdbId":11,"status":"downloading","progress":10},
          {"key":"c","kind":"movie","title":"Some.Torrent.2024","status":"queued","progress":0}
        """#)
        var list = ArrivalList()
        list.add(result(id: 11, title: "Mine"), at: t0)
        let changed = list.sync(requested: asked, downloads: getting, at: t0, inLibrary: { $0.tvdbId == 14 })
        #expect(changed)
        #expect(list.items.map(\.key) == ["movie:11", "series:14", "download:c", "movie:12", "movie:13"])
        #expect(list["movie:13"]?.imported == true)
        let again = list.sync(requested: asked, downloads: getting, at: t0, inLibrary: { $0.tvdbId == 14 })
        #expect(!again)
    }

    /// Churn's catalog lags a title added seconds ago: its download comes
    /// back with the torrent's name and only Radarr's id.
    private let unnamed = #"{"key":"t1","kind":"movie","title":"Christmas.Vacation.1989.1080p","movieId":42,"status":"downloading","progress":11}"#

    @Test func aDownloadChurnCantNameYetJoinsTheTitleStartedHere() throws {
        var list = ArrivalList()
        list.add(result(id: 5825, title: "Christmas Vacation"), at: t0)
        list.update("movie:5825") {
            $0.started = true
            $0.arrId = 42
        }
        let getting = Downloads(try downloads(unnamed))
        list.sync(requested: [], downloads: getting.items, at: t0 + 5, inLibrary: { _ in false })
        #expect(list.items.map(\.key) == ["movie:5825"])
        let arrival = try #require(list["movie:5825"])
        #expect(arrival.status(step: nil, download: getting.download(for: arrival), inLibrary: false)
            == .downloading(progress: 0.11, secondsLeft: nil))
    }

    @Test func aDownloadChurnCantNameYetJoinsWhatChurnSaysWasRequested() throws {
        let asked = try requested(#"{"kind":"movie","arrId":42,"title":"Christmas Vacation","tmdbId":5825,"available":false}"#)
        var list = ArrivalList()
        list.sync(requested: asked, downloads: try downloads(unnamed), at: t0, inLibrary: { _ in false })
        #expect(list.items.map(\.key) == ["movie:5825"])
        #expect(list["movie:5825"]?.arrId == 42)
    }

    @Test func aNamelessEntryFromEarlierGoesOnceItsTitleIsKnown() throws {
        var list = ArrivalList()
        list.sync(requested: [], downloads: try downloads(unnamed), at: t0, inLibrary: { _ in false })
        #expect(list.items.map(\.key) == ["download:t1"])
        list.add(result(id: 5825, title: "Christmas Vacation"), at: t0 + 1)
        list.update("movie:5825") { $0.arrId = 42 }
        let changed = list.sync(requested: [], downloads: try downloads(unnamed), at: t0 + 2, inLibrary: { _ in false })
        #expect(changed)
        #expect(list.items.map(\.key) == ["movie:5825"])
    }

    @Test func anotherTitlesDownloadStaysSeparate() throws {
        var list = ArrivalList()
        list.add(result(id: 5825, title: "Christmas Vacation"), at: t0)
        list.update("movie:5825") { $0.arrId = 7 }
        let getting = Downloads(try downloads(unnamed))
        list.sync(requested: [], downloads: getting.items, at: t0, inLibrary: { _ in false })
        #expect(list.items.map(\.key) == ["movie:5825", "download:t1"])
        #expect(getting.download(for: try #require(list["movie:5825"])) == nil)
    }

    @Test func aLongDownloadSurvivesTheGapBeforeTheLibraryListsIt() throws {
        let end = t0 + 900
        var list = ArrivalList([Arrival(result(), at: t0)])
        let active = Downloads([download(.downloading, 98)])
        let finished = list.observeDownloads(from: active, to: Downloads(), at: end, lastCheck: end - 1)
        #expect(finished)
        list.sync(requested: [], downloads: [], at: end, inLibrary: { _ in false })
        let pending = try #require(list["movie:1"])
        #expect(pending.status(step: nil, download: nil, inLibrary: false) == .importing)
        let tooSoon = list.observeDownloads(from: Downloads(), to: Downloads(), at: end + 19, lastCheck: end)
        #expect(!tooSoon)
        let due = list.observeDownloads(from: Downloads(), to: Downloads(), at: end + 20, lastCheck: end)
        #expect(due)
        #expect(list.arrived({ _ in true }, at: end + 20).count == 1)
        #expect(list.arrived({ _ in true }, at: end + 21).isEmpty)
    }

    @Test func aCancelledMovieCanBeRetriedOrRemovedAfterTheImportWindow() throws {
        let end = t0 + 900
        var movie = Arrival(result(), at: t0)
        movie.started = true
        var list = ArrivalList([movie])
        let active = Downloads([download(.downloading, 35)])
        let finished = list.observeDownloads(from: active, to: Downloads(), at: end, lastCheck: end)
        #expect(finished)
        let asked = try requested(#"{"kind":"movie","arrId":7,"title":"Dune","tmdbId":1,"available":false}"#)
        list.sync(requested: asked, downloads: [], at: end + 120, inLibrary: { _ in false })
        #expect(list["movie:1"]?.status(step: nil, download: nil, inLibrary: false) == .importing)
        list.sync(requested: asked, downloads: [], at: end + 121, refreshedLibrary: true, inLibrary: { _ in false })
        let cancelled = try #require(list["movie:1"])
        #expect(cancelled.status(step: nil, download: nil, inLibrary: false).canRetry)
        list.sync(requested: [], downloads: [], at: end + 122, inLibrary: { _ in false })
        #expect(list.items.isEmpty)
    }

    @Test func aResumedDownloadReplacesPendingImportAndAWarnedOneCanStillFail() throws {
        var list = ArrivalList([Arrival(result(), at: t0)])
        let active = Downloads([download(.importing)])
        let warning = Downloads([download(.warning)])
        let finished = list.observeDownloads(from: active, to: Downloads(), at: t0, lastCheck: t0)
        #expect(finished)
        let resumed = list.observeDownloads(from: Downloads(), to: warning, at: t0 + 1, lastCheck: t0)
        #expect(!resumed)
        let stopped = list.observeDownloads(from: warning, to: Downloads(), at: t0 + 2, lastCheck: t0)
        #expect(stopped)
        let movie = try #require(list["movie:1"])
        #expect(movie.status(step: nil, download: nil, inLibrary: false).canRetry)
    }

    @Test func dropsWhatWasCancelledButNotWhatWasJustAskedFor() throws {
        var list = ArrivalList()
        list.add(result(id: 1), at: t0)                       // cancelled on the web
        list.add(result(id: 2), at: t0 + 590)                 // asked for here a moment ago
        list.add(result(id: 3), at: t0)                       // arrived
        list.arrived({ $0.tmdbId == 3 }, at: t0)
        list.sync(requested: [], downloads: [], at: t0 + 700, inLibrary: { $0.tmdbId == 3 })
        #expect(Set(list.items.map(\.key)) == ["movie:2", "movie:3"])
    }

    @Test func survivesBeingSaved() throws {
        var list = ArrivalList()
        list.add(result(.series, id: 7, title: "The Bear"), at: t0)
        list.update("series:7") { $0.problem = .noCopy(nil) }
        let copy = try JSONDecoder().decode(ArrivalList.self, from: JSONEncoder().encode(list))
        #expect(copy == list)
    }
}
