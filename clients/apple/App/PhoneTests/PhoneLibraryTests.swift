import ChurnAPI
import Foundation
import Testing
@testable import Churn

@MainActor
@Suite struct PhoneLibraryTests {
    @Test func refreshLoadsContinueWatching() async {
        let rig = await PhoneRig.ready()
        rig.churn.answer("GET library/resume", ["state": "ok", "items": [Fixture.resume("j1"), Fixture.resume("e1", series: "j3")]])
        await rig.model.refresh()
        #expect(rig.model.continueWatching.map(\.id) == ["j1", "e1"])
    }

    @Test func aFailedLookKeepsWhatWasShown() async {
        let rig = await PhoneRig.ready()
        rig.churn.offline = true
        await rig.model.refresh()
        #expect(rig.model.reachable == false)
        #expect(rig.model.library.count == 3)
        rig.churn.offline = false
        await rig.model.refresh()
        #expect(rig.model.reachable)
    }

    @Test func comingBackAfterAWhileReloadsTheLibrary() async {
        let rig = await PhoneRig.ready()
        rig.churn.answer("GET library", ["state": "ok", "items": StubChurn.library + [Fixture.duneInLibrary]])
        rig.model.lastLibraryCheck = .now - PhoneModel.reloadOnReturnAfter - 1
        await rig.model.becameActive()
        #expect(rig.model.library.count == 4)
    }

    @Test func comingBackAtOnceDoesNotReload() async {
        let rig = await PhoneRig.ready()
        let before = rig.churn.requests.filter { $0 == "GET library" }.count
        await rig.model.becameActive()
        #expect(rig.churn.requests.filter { $0 == "GET library" }.count == before)
    }

    @Test func comingBackSignedOutDoesNothing() async {
        let rig = PhoneRig()
        await rig.model.becameActive()
        #expect(rig.churn.requests.isEmpty)
    }

    @Test func openForAWhileReloadsWithNothingOnItsWay() async {
        let rig = await PhoneRig.ready()
        await rig.model.refreshDownloads()
        rig.churn.answer("GET library", ["state": "ok", "items": StubChurn.library + [Fixture.duneInLibrary]])
        rig.model.lastLibraryCheck = .now - PhoneModel.libraryMaxAge - 1
        await rig.model.refreshDownloads()
        #expect(rig.model.library.count == 4)
    }

    @Test func refreshBeforeSigningInDoesNothing() async {
        let rig = PhoneRig()
        await rig.model.refresh()
        #expect(rig.churn.requests.isEmpty)
    }

    @Test func openedOfflineItLearnsWhoIsSignedInLater() async {
        let rig = PhoneRig(signedIn: household())
        rig.churn.offline = true
        await rig.model.start()
        #expect(rig.model.user == nil)
        rig.churn.offline = false
        await rig.model.refresh()
        #expect(rig.model.user?.name == "Sam")
    }

    @Test func resumeOffersOnlyAPartWatchedTitle() async {
        let rig = await PhoneRig.ready()
        rig.churn.answer("GET library/resume", ["state": "ok", "items": [
            Fixture.resume("j1", ticks: 500),
            Fixture.resume("j2", ticks: 0),
            Fixture.resume("e2", series: "j3", ticks: 0, upNext: true),
        ]])
        await rig.model.refresh()
        #expect(rig.model.resumeItem(for: "j1")?.positionTicks == 500)
        #expect(rig.model.resumeItem(for: "j2") == nil)
        #expect(rig.model.resumeItem(for: "e2") == nil)
        #expect(rig.model.resumeItem(for: "nope") == nil)
        #expect(rig.model.resumeItem(forSeries: "j3")?.id == "e2")
        #expect(rig.model.resumeItem(forSeries: "j1") == nil)
    }

    @Test func playSetsWhatIsPlaying() {
        let rig = PhoneRig()
        rig.model.play(PlayRequest(itemId: "j1", title: "Arrival", startSeconds: 0))
        #expect(rig.model.playing?.itemId == "j1")
        #expect(rig.model.playing?.startSeconds == 0)
    }

    @Test func imagesComeFromChurn() async {
        let rig = await PhoneRig.ready()
        #expect(rig.model.image("/posters/a.jpg")?.absoluteString == "https://churn.test/posters/a.jpg")
        #expect(rig.model.image(nil) == nil)
        #expect(rig.model.image("j1", width: 300)?.host() == "churn.test")
        #expect(PhoneRig().model.image("/posters/a.jpg") == nil)
    }

    @Test func positionsWatchedOfflineGoToChurnFirst() async {
        let rig = await PhoneRig.ready()
        rig.churn.answer("GET playback/items/j1", Fixture.playback("j1"))
        await rig.model.offline.download("j1", seriesId: nil, client: rig.model.client!)
        rig.model.offline.played("j1", positionTicks: 4_000, sent: false)
        rig.churn.answer("POST playback/items/j1/stop", [:] as [String: Any])
        await rig.model.refresh()
        #expect(rig.churn.requested("POST playback/items/j1/stop"))
        #expect(rig.model.offline.shelf.unsent.isEmpty)
    }

    @Test func anUnsentPositionStaysUnsentIfChurnRefuses() async {
        let rig = await PhoneRig.ready()
        rig.churn.answer("GET playback/items/j1", Fixture.playback("j1"))
        await rig.model.offline.download("j1", seriesId: nil, client: rig.model.client!)
        rig.model.offline.played("j1", positionTicks: 4_000, sent: false)
        await rig.model.refresh()
        #expect(rig.model.offline.shelf.unsent.map(\.id) == ["j1"])
    }

    @Test func theLiveActivityTokenGoesToChurn() async {
        let rig = await PhoneRig.ready()
        await rig.activity.tokenChanged(Data([1, 2, 3]))
        #expect(rig.churn.requested("POST live-activity"))
    }
}

@MainActor
@Suite struct PhoneGettingTests {
    private func movie() throws -> SearchResult { try decode(Fixture.dune) }
    private func show() throws -> SearchResult { try decode(Fixture.severance) }

    private func readyToFetch() async -> PhoneRig {
        let rig = await PhoneRig.ready()
        rig.churn.answer("POST requests", Fixture.added)
        rig.churn.answer("GET library/movies/42/releases", Fixture.releases)
        rig.churn.answer("POST library/movies/42/releases/grab", ["status": "grabbed", "title": "Dune"])
        return rig
    }

    @Test func gettingAMovieStartsItsDownload() async throws {
        let rig = await readyToFetch()
        let dune = try movie()
        await rig.model.get(dune)
        let arrival = try #require(rig.model.arrivals[Fixture.duneKey])
        #expect(arrival.started == true)
        #expect(arrival.arrId == 42)
        #expect(arrival.problem == nil)
        #expect(rig.model.fetchSteps.isEmpty)
        #expect(rig.churn.requested("POST library/movies/42/releases/grab"))
        #expect(rig.model.status(of: arrival) == .starting)
        #expect(rig.model.activeCount == 1)
        #expect(await eventually { rig.notices.asked == 1 })
        #expect(rig.activity.shown.last?.moving != nil)
    }

    @Test func gettingAShowAddsIt() async throws {
        let rig = await PhoneRig.ready()
        rig.churn.answer("POST requests", ["status": "added", "service": "sonarr", "title": "Severance", "id": 7])
        let severance = try show()
        await rig.model.get(severance)
        let arrival = try #require(rig.model.arrivals[severance.key])
        #expect(rig.model.status(of: arrival) == .requested)
        #expect(!rig.churn.requests.contains { $0.contains("releases") })
    }

    @Test func noCopyIsKeptWithTheReason() async throws {
        let rig = await readyToFetch()
        rig.churn.answer("GET library/movies/42/releases", Fixture.noReleases)
        let dune = try movie()
        await rig.model.get(dune)
        let arrival = try #require(rig.model.arrivals[Fixture.duneKey])
        #expect(rig.model.status(of: arrival) == .noCopy("Nothing found."))
        #expect(rig.model.canGet(dune))
    }

    @Test func aFailureIsKeptAndCanBeTriedAgain() async throws {
        let rig = await PhoneRig.ready()
        rig.churn.answer("POST requests", status: 500, ["error": ["code": "boom", "message": "Radarr is down."]])
        let dune = try movie()
        await rig.model.get(dune)
        let arrival = try #require(rig.model.arrivals[Fixture.duneKey])
        guard case .failed = rig.model.status(of: arrival) else {
            Issue.record("expected a failure, got \(rig.model.status(of: arrival))")
            return
        }
        #expect(rig.model.canGet(dune))
    }

    @Test func aSecondPressWhileFetchingDoesNothing() async throws {
        let rig = await readyToFetch()
        let dune = try movie()
        async let first: Void = rig.model.get(dune)
        async let second: Void = rig.model.get(dune)
        _ = await (first, second)
        #expect(rig.churn.requests.filter { $0 == "POST requests" }.count == 1)
    }

    @Test func gettingNeedsASignIn() async throws {
        let rig = PhoneRig()
        await rig.model.get(try movie())
        #expect(rig.model.arrivals.items.isEmpty)
        #expect(rig.churn.requests.isEmpty)
    }

    @Test func whatCanBeGot() throws {
        let rig = PhoneRig()
        #expect(rig.model.canGet(try movie()))
        var owned = Fixture.dune
        owned["inLibrary"] = true
        owned["available"] = true
        #expect(!rig.model.canGet(try decode(owned)))
        // Asked for but never downloaded: worth asking again.
        owned["available"] = false
        #expect(rig.model.canGet(try decode(owned)))
        var showOwned = Fixture.severance
        showOwned["inLibrary"] = true
        #expect(!rig.model.canGet(try decode(showOwned)))
    }

    @Test func aDownloadInChurnShowsOnASearchResult() async throws {
        let rig = await PhoneRig.ready()
        rig.churn.answer("GET activity", ["items": [Fixture.downloading(progress: 50)]])
        await rig.model.refreshDownloads()
        let dune = try movie()
        #expect(rig.model.status(of: dune) == .downloading(progress: 0.5, secondsLeft: 600))
        #expect(!rig.model.canGet(dune))
        var other = Fixture.dune
        other["tmdbId"] = 1
        other["key"] = "movie:1"
        #expect(rig.model.status(of: try decode(SearchResult.self, other)) == nil)
    }
}

@MainActor
@Suite struct PhoneOnItsWayTests {
    /// Dune, asked for on this iPhone and saved for Sam.
    private func savedArrival(in defaults: UserDefaults, requestedAt: Date = .now) throws {
        var list = ArrivalList()
        list.add(try decode(Fixture.dune), at: requestedAt)
        defaults.set(try JSONEncoder().encode(list), forKey: "arrivals.sam")
    }

    @Test func whatWasAskedForIsSavedPerPerson() async throws {
        let rig = await PhoneRig.ready()
        rig.churn.answer("POST requests", status: 500, ["error": ["code": "boom", "message": "No."]])
        await rig.model.get(try decode(Fixture.dune))
        let data = try #require(rig.defaults.data(forKey: "arrivals.sam"))
        let saved = try JSONDecoder().decode(ArrivalList.self, from: data)
        #expect(saved[Fixture.duneKey] != nil)
    }

    @Test func savedArrivalsLoadAtLaunch() async throws {
        let defaults = freshDefaults()
        try savedArrival(in: defaults)
        let rig = PhoneRig(signedIn: household(), defaults: defaults)
        await rig.model.start()
        #expect(rig.model.arrivals[Fixture.duneKey] != nil)
        #expect(rig.model.activeCount == 1)
    }

    @Test func anotherPersonsArrivalsAreNotLoaded() async throws {
        let defaults = freshDefaults()
        try savedArrival(in: defaults)
        let rig = PhoneRig(signedIn: household([("alex", "Alex")], current: "alex"), defaults: defaults)
        rig.churn.answer("GET auth/session", ["authenticated": true, "user": ["id": "alex", "name": "Alex", "isAdmin": false]])
        await rig.model.start()
        #expect(rig.model.arrivals.items.isEmpty)
    }

    @Test func nothingIsReadyUntilChurnsDownloadsAreKnown() async throws {
        let defaults = freshDefaults()
        try savedArrival(in: defaults)
        let rig = PhoneRig(signedIn: household(), defaults: defaults)
        rig.churn.answer("GET library", ["state": "ok", "items": StubChurn.library + [Fixture.duneInLibrary]])
        await rig.model.start()
        #expect(rig.model.arrivals[Fixture.duneKey]?.readyAt == nil)
        #expect(rig.notices.allPosted.isEmpty)

        await rig.model.refreshDownloads()
        #expect(rig.model.arrivals[Fixture.duneKey]?.readyAt != nil)
        #expect(rig.notices.allPosted.map(\.key) == [Fixture.duneKey])
        #expect(rig.model.activeCount == 0)
        // The Live Activity ends, saying what arrived.
        #expect(rig.activity.shown.last?.moving == nil)
        #expect(rig.activity.shown.last?.arrived != nil)
    }

    @Test func stillDownloadingIsNotReadyEvenIfInTheLibrary() async throws {
        let defaults = freshDefaults()
        try savedArrival(in: defaults)
        let rig = PhoneRig(signedIn: household(), defaults: defaults)
        rig.churn.answer("GET library", ["state": "ok", "items": StubChurn.library + [Fixture.duneInLibrary]])
        rig.churn.answer("GET activity", ["items": [Fixture.downloading(progress: 80)]])
        await rig.model.start()
        await rig.model.refreshDownloads()
        #expect(rig.model.arrivals[Fixture.duneKey]?.readyAt == nil)
        #expect(rig.notices.allPosted.isEmpty)
        #expect(rig.activity.shown.last?.moving != nil)
    }

    @Test func aReadyNoticeIsPostedOnce() async throws {
        let defaults = freshDefaults()
        try savedArrival(in: defaults)
        let rig = PhoneRig(signedIn: household(), defaults: defaults)
        rig.churn.answer("GET library", ["state": "ok", "items": StubChurn.library + [Fixture.duneInLibrary]])
        await rig.model.start()
        await rig.model.refreshDownloads()
        await rig.model.refresh()
        await rig.model.refresh()
        #expect(rig.notices.allPosted.count == 1)
    }

    @Test func downloadsChurnStartedElsewhereAppear() async throws {
        let rig = await PhoneRig.ready()
        rig.churn.answer("GET activity", ["items": [Fixture.downloading()]])
        await rig.model.refreshDownloads()
        // Known only once Churn's requests are known too: the next look.
        await rig.model.refresh()
        #expect(rig.model.arrivals.items.map(\.title) == ["Dune"])
        #expect(rig.model.activeCount == 1)
    }

    @Test func aMovieFromAnotherDeviceFinishesBetweenLibraryChecks() async throws {
        let rig = await PhoneRig.ready()
        let dune = try decode(SearchResult.self, Fixture.dune)
        rig.churn.answer("GET library/requested", ["items": [
            ["kind": "movie", "arrId": 42, "title": "Dune", "tmdbId": 438_631, "available": false]
        ]])
        await rig.model.refresh()
        rig.churn.answer("GET activity", ["items": [Fixture.downloading(progress: 100, status: "importing")]])
        await rig.model.refreshDownloads()
        let reads = { rig.churn.requests.filter { $0 == "GET library" }.count }

        // Activity ends just after a library read. The next answer still lags behind.
        let before = reads()
        rig.churn.answer("GET activity", ["items": [] as [Any]])
        await rig.model.refreshDownloads()
        #expect(reads() == before + 1)
        #expect(rig.model.status(of: dune) == .importing)
        #expect(!rig.model.canGet(dune))
        #expect(rig.model.activeCount == 1)
        #expect(rig.notices.allPosted.isEmpty)
        await rig.model.refreshDownloads()
        #expect(reads() == before + 1)

        rig.model.lastLibraryCheck = .now - 21
        rig.churn.answer("GET library", ["state": "ok", "items": StubChurn.library + [Fixture.duneInLibrary]])
        await rig.model.refreshDownloads()
        #expect(rig.model.status(of: dune) == .ready)
        #expect(rig.model.activeCount == 0)
        #expect(rig.notices.allPosted.map(\.key) == [Fixture.duneKey])
        #expect(!rig.churn.requested("POST requests"))
    }

    @Test func aFinishingDownloadWaitsBeforeLookingAgain() async throws {
        let rig = await readyToGetDune()
        rig.churn.answer("GET activity", ["items": [Fixture.downloading(progress: 100, status: "importing")]])
        let looksBefore = rig.churn.requests.filter { $0 == "GET library" }.count
        await rig.model.refreshDownloads()
        // Checked under 20 seconds ago: not yet.
        #expect(rig.churn.requests.filter { $0 == "GET library" }.count == looksBefore)
    }

    private func readyToGetDune() async -> PhoneRig {
        let rig = await PhoneRig.ready()
        rig.churn.answer("POST requests", Fixture.added)
        rig.churn.answer("GET library/movies/42/releases", Fixture.releases)
        rig.churn.answer("POST library/movies/42/releases/grab", ["status": "grabbed", "title": "Dune"])
        await rig.model.get(try! decode(Fixture.dune))
        return rig
    }

    @Test func oldArrivalsArePruned() async throws {
        let defaults = freshDefaults()
        try savedArrival(in: defaults, requestedAt: .now.addingTimeInterval(-ArrivalList.keepWaiting - 60))
        let rig = PhoneRig(signedIn: household(), defaults: defaults)
        await rig.model.start()
        #expect(rig.model.arrivals.items.isEmpty)
    }

    @Test func theDemoSavesNoArrivals() async throws {
        let rig = PhoneRig(signedIn: household(), demo: true)
        rig.model.phase = .signIn(StubChurn.baseURL)
        rig.churn.answer("POST tv/pair/start", Fixture.pairing())
        rig.churn.answer("GET tv/pair/ABC123", Fixture.approved)
        rig.model.signIn(presenting: FakeApprovalPage())
        #expect(await eventually { rig.model.phase == .ready })
        rig.churn.answer("POST requests", status: 500, ["error": ["code": "boom", "message": "No."]])
        await rig.model.get(try decode(Fixture.severance))
        #expect(rig.defaults.dictionaryRepresentation().keys.allSatisfy { !$0.hasPrefix("arrivals.") })
    }
}

@MainActor
@Suite struct PhoneBackgroundTests {
    @Test func withoutASignInThereIsNothingToCheck() async {
        let rig = PhoneRig()
        #expect(await rig.model.checkInBackground() == false)
        #expect(rig.churn.requests.isEmpty)
    }

    @Test func aBackgroundLaunchSignsInAndLooks() async throws {
        let defaults = freshDefaults()
        var list = ArrivalList()
        list.add(try decode(Fixture.dune), at: .now)
        defaults.set(try JSONEncoder().encode(list), forKey: "arrivals.sam")
        let rig = PhoneRig(signedIn: household(), defaults: defaults)
        #expect(await rig.model.checkInBackground() == true)
        #expect(rig.model.phase == .ready)
        #expect(rig.churn.requested("GET activity"))
        // Not checking the token on a background launch: no session ask first.
        #expect(rig.churn.requests.first != "GET auth/session")
    }

    @Test func nothingOnItsWayMeansNoMoreChecks() async {
        let rig = PhoneRig(signedIn: household())
        #expect(await rig.model.checkInBackground() == false)
    }

    @Test func itArrivingInTheBackgroundIsAnnounced() async throws {
        let defaults = freshDefaults()
        var list = ArrivalList()
        list.add(try decode(Fixture.dune), at: .now)
        defaults.set(try JSONEncoder().encode(list), forKey: "arrivals.sam")
        let rig = PhoneRig(signedIn: household(), defaults: defaults)
        rig.churn.answer("GET library", ["state": "ok", "items": StubChurn.library + [Fixture.duneInLibrary]])
        #expect(await rig.model.checkInBackground() == false)
        #expect(rig.notices.allPosted.map(\.key) == [Fixture.duneKey])
    }

    @Test func theDemoNeverChecksInTheBackground() async {
        let rig = PhoneRig(signedIn: household(), demo: true)
        #expect(await rig.model.checkInBackground() == false)
    }
}
