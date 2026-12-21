import ChurnAPI
import Foundation
import Testing
@testable import Churn

/// Getting titles the household doesn't have, and On its way.
@MainActor
@Suite struct TVGettingTests {
    private static let dune = 438_631

    /// Churn adds Dune as Radarr movie 7, and its search finds a 4K and a 1080p copy.
    private func duneFindable(_ rig: TVRig) {
        rig.churn.answer("POST requests", ["status": "added", "title": "Dune", "id": 7])
        rig.churn.answer("GET library/movies/7/releases", JSON.releases([
            JSON.group(tier: 3, [("r4k", "Dune.2021.2160p.WEB-DL.DDP5.1.H.265-GRP")]),
            JSON.group(tier: 2, [("r1080", "Dune.2021.1080p.WEB-DL.DDP5.1.H.264-GRP")]),
        ]))
        rig.churn.answer("POST library/movies/7/releases/grab", [:] as [String: Any])
    }

    // MARK: Getting a movie

    @Test func gettingAMovieOnA4KScreenStartsThe4KCopy() async throws {
        let rig = await TVRig.ready(screen4K: true)
        duneFindable(rig)
        let dune = try searchResult(id: Self.dune)
        await rig.model.get(dune)
        #expect(rig.transport.lastBody("POST library/movies/7/releases/grab")?["releaseId"] as? String == "r4k")
        #expect(rig.transport.lastBody("POST requests")?["tmdbId"] as? Int == Self.dune)
        let arrival = try #require(rig.model.arrival(for: dune))
        #expect(arrival.started == true)
        #expect(arrival.arrId == 7)
        #expect(arrival.problem == nil)
        #expect(rig.model.fetchSteps.isEmpty)
        #expect(rig.model.status(of: arrival) == .starting)
    }

    @Test func gettingAMovieOnA1080pScreenStartsThe1080pCopy() async throws {
        let rig = await TVRig.ready(screen4K: false)
        duneFindable(rig)
        await rig.model.get(try searchResult(id: Self.dune))
        #expect(rig.transport.lastBody("POST library/movies/7/releases/grab")?["releaseId"] as? String == "r1080")
    }

    @Test func whatWasAskedForIsSavedForThatPerson() async throws {
        let rig = await TVRig.ready()
        duneFindable(rig)
        await rig.model.get(try searchResult(id: Self.dune))
        let saved = try #require(savedArrivals(for: "sam", in: rig.defaults))
        #expect(saved.items.map(\.key) == ["movie:\(Self.dune)"])
        #expect(saved.items.first?.started == true)
        #expect(savedArrivals(for: "alex", in: rig.defaults) == nil)
    }

    @Test func noCopyFoundIsKeptWithChurnsReason() async throws {
        let rig = await TVRig.ready()
        rig.churn.answer("POST requests", ["status": "added", "title": "Dune", "id": 7])
        rig.churn.answer("GET library/movies/7/releases",
                         ["state": "error", "detail": "No indexers.", "groups": [] as [Any]])
        let dune = try searchResult(id: Self.dune)
        await rig.model.get(dune)
        let arrival = try #require(rig.model.arrival(for: dune))
        #expect(arrival.problem == .noCopy("No indexers."))
        #expect(rig.model.status(of: arrival) == .noCopy("No indexers."))
        #expect(!rig.churn.requested("POST library/movies/7/releases/grab"))
    }

    @Test func aFailedRequestSaysWhyAndCanBeTriedAgain() async throws {
        let rig = await TVRig.ready()
        rig.churn.answer("POST requests", status: 500, ["error": ["code": "radarr", "message": "Radarr is down."]])
        let dune = try searchResult(id: Self.dune)
        await rig.model.get(dune)
        let arrival = try #require(rig.model.arrival(for: dune))
        #expect(arrival.problem == .failed("Radarr is down."))
        #expect(rig.model.status(of: arrival).canRetry)
        // Again, now Churn works: the problem goes.
        duneFindable(rig)
        await rig.model.get(dune)
        #expect(rig.model.arrival(for: dune)?.problem == nil)
        #expect(rig.model.arrival(for: dune)?.started == true)
    }

    @Test func gettingAShowAsksChurnAndWaitsForSeasonsOnTheWeb() async throws {
        let rig = await TVRig.ready()
        rig.churn.answer("POST requests", ["status": "added", "title": "Severance", "id": 3])
        let show = try searchResult(.series, id: 371_980, title: "Severance")
        await rig.model.get(show)
        #expect(rig.transport.lastBody("POST requests")?["tvdbId"] as? Int == 371_980)
        #expect(rig.transport.lastBody("POST requests")?["kind"] as? String == "series")
        let arrival = try #require(rig.model.arrival(for: show))
        #expect(rig.model.status(of: arrival) == .requested)
        #expect(!rig.churn.requests.contains { $0.hasSuffix("/releases") })
    }

    @Test func gettingWithNobodySignedInDoesNothing() async throws {
        let rig = TVRig()
        await rig.model.get(try searchResult(id: Self.dune))
        #expect(rig.model.arrivals.items.isEmpty)
        #expect(rig.churn.requests.isEmpty)
    }

    @Test func gettingLooksAtDownloadsAfterwards() async throws {
        let rig = await TVRig.ready()
        duneFindable(rig)
        rig.churn.answer("GET activity", ["items": [JSON.download(tmdbId: Self.dune, progress: 40, timeLeft: "00:10:00")]])
        let dune = try searchResult(id: Self.dune)
        await rig.model.get(dune)
        let arrival = try #require(rig.model.arrival(for: dune))
        #expect(rig.model.status(of: arrival) == .downloading(progress: 0.4, secondsLeft: 600))
    }

    // MARK: On its way

    @Test func eachPersonHasTheirOwnList() async throws {
        let rig = TVRig(signedIn: household([("sam", "Sam"), ("alex", "Alex")], current: "sam")) { setup in
            saveArrivals([try! searchResult(id: Self.dune)], for: "sam", in: setup.defaults)
            saveArrivals([try! searchResult(id: 1, title: "Other")], for: "alex", in: setup.defaults)
        }
        await rig.model.start()
        #expect(rig.model.arrivals.items.map(\.key) == ["movie:\(Self.dune)"])
        let alex = try #require(rig.model.household?.people.first { $0.userId == "alex" })
        await rig.model.choose(alex)
        #expect(rig.model.arrivals.items.map(\.key) == ["movie:1"])
    }

    @Test func somethingArrivingSaysSoAndIsReady() async throws {
        let rig = TVRig(signedIn: household()) { setup in
            saveArrivals([try! searchResult(id: 329_865, title: "Arrival")], for: "sam", in: setup.defaults)
        }
        await rig.model.start()
        // Marked once Churn's downloads show nothing is still coming.
        await rig.model.refreshDownloads()
        let arrival = try #require(rig.model.arrivals.items.first)
        #expect(arrival.readyAt != nil)
        #expect(rig.model.justArrived?.key == "movie:329865")
        #expect(rig.model.status(of: arrival) == .ready)
        #expect(savedArrivals(for: "sam", in: rig.defaults)?.items.first?.readyAt != nil)
    }

    // At launch On its way used to be checked against the library before
    // downloads were read, so a title still downloading was marked ready.
    @Test
    func somethingStillDownloadingIsntReadyYet() async throws {
        let rig = TVRig(signedIn: household()) { setup in
            saveArrivals([try! searchResult(id: 329_865, title: "Arrival")], for: "sam", in: setup.defaults)
        }
        rig.churn.answer("GET activity", ["items": [JSON.download(tmdbId: 329_865)]])
        await rig.model.start()
        await rig.model.refreshDownloads()
        // Still downloading, so not ready, at launch or after.
        #expect(rig.model.arrivals.items.first?.readyAt == nil)
        #expect(rig.model.justArrived == nil)
    }

    @Test func whatArrivedWhileClosedIsReadyOnceDownloadsAreKnown() async throws {
        let rig = TVRig(signedIn: household()) { setup in
            saveArrivals([try! searchResult(id: 329_865, title: "Arrival")], for: "sam", in: setup.defaults)
        }
        await rig.model.start()
        #expect(rig.model.arrivals.items.first?.readyAt == nil)
        await rig.model.refreshDownloads()
        #expect(rig.model.arrivals.items.first?.readyAt != nil)
        #expect(rig.model.justArrived?.title == "Arrival")
    }

    @Test func somethingDownloadingIsntReadyOnceDownloadsAreKnown() async throws {
        let rig = await TVRig.ready()
        rig.churn.answer("GET activity", ["items": [JSON.download(tmdbId: 329_865)]])
        await rig.model.refreshDownloads()
        rig.churn.answer("POST requests", ["status": "already_exists", "title": "Arrival", "id": 9])
        rig.churn.answer("GET library/movies/9/releases", JSON.releases([]))
        let arrival = try searchResult(id: 329_865, title: "Arrival")
        await rig.model.get(arrival)
        await rig.model.refresh()
        #expect(rig.model.arrival(for: arrival)?.readyAt == nil)
        #expect(rig.model.justArrived == nil)
        rig.churn.answer("GET activity", ["items": [] as [Any]])
        await rig.model.refreshDownloads()
        await rig.model.refresh()
        #expect(rig.model.arrival(for: arrival)?.readyAt != nil)
        #expect(rig.model.justArrived?.key == arrival.key)
    }

    @Test func watchingWhatArrivedTakesItOffTheList() async throws {
        let rig = TVRig(signedIn: household()) { setup in
            saveArrivals([try! searchResult(id: 329_865, title: "Arrival"), try! searchResult(id: Self.dune)],
                         for: "sam", in: setup.defaults)
        }
        await rig.model.start()
        await rig.model.refreshDownloads()
        #expect(rig.model.justArrived != nil)
        let reloads = rig.reloads.value
        rig.model.play(PlayRequest(itemId: "j1", title: "Arrival"))
        #expect(rig.model.justArrived == nil)
        #expect(rig.model.arrivals.items.map(\.key) == ["movie:\(Self.dune)"])
        #expect(savedArrivals(for: "sam", in: rig.defaults)?.items.map(\.key) == ["movie:\(Self.dune)"])
        // The Top Shelf's Ready row loses it too.
        #expect(await eventually { rig.reloads.value > reloads })
        #expect(rig.shelf.load().ready.isEmpty)
    }

    @Test func seeingSomethingNotAskedForChangesNothing() async throws {
        let rig = TVRig(signedIn: household()) { setup in
            saveArrivals([try! searchResult(id: Self.dune)], for: "sam", in: setup.defaults)
        }
        await rig.model.start()
        let before = rig.model.arrivals
        rig.model.markSeen(rig.model.library[1])
        #expect(rig.model.arrivals == before)
    }

    @Test func churnsRequestsJoinTheListOnceDownloadsAreKnown() async throws {
        let rig = TVRig(signedIn: household())
        rig.churn.answer("GET library/requested", ["items": [
            ["kind": "movie", "arrId": 7, "title": "Dune", "tmdbId": Self.dune, "available": false],
        ]])
        await rig.model.start()
        // Requests are read with the library, but nothing changes until downloads are too.
        #expect(rig.model.arrivals.items.isEmpty)
        await rig.model.refreshDownloads()
        #expect(rig.model.arrivals.items.map(\.key) == ["movie:\(Self.dune)"])
        #expect(rig.model.arrivals.items.first?.arrId == 7)
    }

    @Test func leavingActivityChecksForAnArrivalEvenAfterARecentRead() async throws {
        let rig = await TVRig.ready()
        let dune = try searchResult(id: Self.dune)
        rig.churn.answer("GET activity", ["items": [Fixture.downloading(progress: 95)]])
        await rig.model.refreshDownloads()
        await rig.model.refreshDownloads()
        rig.churn.answer("GET library", ["state": "ok", "items": StubChurn.library + [Fixture.duneInLibrary]])
        rig.churn.answer("GET activity", ["items": [] as [Any]])
        await rig.model.refreshDownloads()
        #expect(rig.model.requestStatus(for: dune) == .ready)
        #expect(rig.model.justArrived?.key == dune.key)
    }

    @Test func aFinishingDownloadRefreshesTheLibraryAtMostEvery20Seconds() async throws {
        let rig = TVRig(signedIn: household()) { setup in
            saveArrivals([try! searchResult(id: Self.dune)], for: "sam", in: setup.defaults)
        }
        rig.churn.answer("GET activity", ["items": [JSON.download(tmdbId: Self.dune, status: "importing")]])
        await rig.model.start()
        let libraryReads = { rig.churn.requests.filter { $0 == "GET library" }.count }
        #expect(libraryReads() == 1)
        await rig.model.refreshDownloads()
        #expect(libraryReads() == 2)
        await rig.model.refreshDownloads()
        #expect(libraryReads() == 2)
    }

    @Test func nothingOnItsWayMeansNoLibraryRefresh() async {
        let rig = await TVRig.ready()
        rig.churn.answer("GET activity", ["items": [JSON.download(tmdbId: Self.dune, status: "importing")]])
        await rig.model.refreshDownloads()
        #expect(rig.churn.requests.filter { $0 == "GET library" }.count == 1)
        #expect(rig.model.downloads.items.count == 1)
    }

    @Test func downloadsFailingToLoadChangeNothing() async throws {
        let rig = TVRig(signedIn: household()) { setup in
            saveArrivals([try! searchResult(id: Self.dune)], for: "sam", in: setup.defaults)
        }
        rig.churn.forget("GET activity")
        await rig.model.start()
        await rig.model.refreshDownloads()
        #expect(rig.churn.requests.filter { $0 == "GET library" }.count == 1)
        #expect(rig.model.arrivals.items.count == 1)
    }

    @Test func statusesFollowTheDownload() async throws {
        let rig = TVRig(signedIn: household()) { setup in
            saveArrivals([try! searchResult(id: Self.dune)], for: "sam", in: setup.defaults) { list in
                list.update("movie:\(Self.dune)") { $0.started = true }
            }
        }
        await rig.model.start()
        let arrival = try #require(rig.model.arrivals.items.first)
        #expect(rig.model.status(of: arrival) == .starting)
        for (status, expected) in [("queued", Arrival.Status.waiting), ("importing", .importing),
                                   ("warning", .attention)] {
            rig.churn.answer("GET activity", ["items": [JSON.download(tmdbId: Self.dune, status: status)]])
            await rig.model.refreshDownloads()
            #expect(rig.model.status(of: arrival) == expected)
        }
    }

    // MARK: Not interested and favourites

    @Test func hidingAMovieHidesItAtOnce() async throws {
        let rig = await TVRig.ready()
        rig.churn.answer("POST recommendations/hidden", [:] as [String: Any])
        let dune = try searchResult(id: Self.dune)
        await rig.model.hide(dune)
        #expect(rig.model.hidden == [dune.key])
        #expect(rig.transport.lastBody("POST recommendations/hidden")?["tmdbId"] as? Int == Self.dune)
    }

    @Test func hidingThatChurnRefusesComesBack() async throws {
        let rig = await TVRig.ready()
        await rig.model.hide(try searchResult(id: Self.dune))
        #expect(rig.model.hidden.isEmpty)
    }

    @Test func favouritingAMovie() async throws {
        let rig = await TVRig.ready()
        rig.churn.answer("PUT recommendations/favorites/\(Self.dune)", [:] as [String: Any])
        let dune = try searchResult(id: Self.dune)
        await rig.model.favourite(dune)
        #expect(rig.model.favourites == [dune.key])
        rig.churn.forget("PUT recommendations/favorites/\(Self.dune)")
        await rig.model.favourite(dune)
        #expect(rig.model.favourites.isEmpty)
    }

    @Test func signingOutForgetsHiddenAndFavourites() async throws {
        let rig = TVRig(signedIn: household([("sam", "Sam"), ("alex", "Alex"), ("kim", "Kim")], current: "sam"))
        await rig.model.start()
        rig.churn.answer("POST recommendations/hidden", [:] as [String: Any])
        await rig.model.hide(try searchResult(id: Self.dune))
        rig.model.signOut()
        #expect(rig.model.hidden.isEmpty)
        #expect(rig.model.arrivals.items.isEmpty)
    }

    // MARK: Demo arrivals

    @Test func demoArrivalsFillOnItsWayAndSaveNothing() async throws {
        let rig = TVRig(signedIn: household(), demoArrivals: true)
        await rig.model.start()
        #expect(rig.model.arrivals.items.count == 6)
        #expect(rig.model.arrivals.items.contains { $0.readyAt != nil })
        #expect(rig.model.fetchSteps["movie:900003"] == .finding)
        #expect(!rig.churn.requested("GET library/requested"))
        await rig.model.refreshDownloads()
        #expect(!rig.churn.requested("GET activity"))
        #expect(savedArrivals(for: "sam", in: rig.defaults) == nil)
    }
}
