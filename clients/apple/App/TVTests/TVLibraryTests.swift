import ChurnAPI
import Foundation
import Testing
@testable import Churn

/// Home's lists, the copy kept for next launch, and the Top Shelf.
@MainActor
@Suite struct TVLibraryTests {
    @Test func continueWatchingSplitsIntoInProgressAndUpNext() async {
        let rig = await TVRig.ready()
        rig.churn.answer("GET library/resume", ["state": "ok", "items": [
            JSON.resume("j1", title: "Arrival"),
            JSON.resume("e202", title: "The Bear", kind: "episode", position: 0, upNext: true, seriesId: "j3",
                        episodeTitle: "Pasta", season: 2, episode: 2),
            JSON.resume("e101", title: "The Bear", kind: "episode", upNext: false, seriesId: "j3",
                        episodeTitle: "System", season: 1, episode: 1),
        ]])
        await rig.model.refresh()
        #expect(rig.model.inProgress.map(\.id) == ["j1", "e101"])
        #expect(rig.model.upNext.map(\.id) == ["e202"])
        #expect(rig.model.continueWatching.count == 3)
    }

    @Test func homeIsKeptForEachPersonForNextLaunch() async throws {
        let rig = await TVRig.ready()
        rig.churn.answer("GET library/resume", ["state": "ok", "items": [JSON.resume("j1", title: "Arrival")]])
        await rig.model.refresh()
        let saved = try #require(rig.homeCache.load(for: "sam"))
        #expect(saved.library.map(\.id) == ["j1", "j2", "j3"])
        #expect(saved.continueWatching.map(\.id) == ["j1"])
        #expect(rig.homeCache.load(for: "alex") == nil)
    }

    @Test func aLibraryChurnCantReadSaysWhyAndIsntKept() async {
        let rig = TVRig(signedIn: household())
        rig.churn.answer("GET library", ["state": "unreachable", "detail": "Jellyfin is down.", "items": [] as [Any]])
        await rig.model.start()
        #expect(rig.model.libraryProblem == "Jellyfin is down.")
        #expect(rig.homeCache.load(for: "sam") == nil)
        #expect(rig.model.phase == .ready)
    }

    @Test func aLibraryProblemWithoutDetailNamesTheState() async {
        let rig = TVRig(signedIn: household())
        rig.churn.answer("GET library", ["state": "unauthorized", "items": [] as [Any]])
        await rig.model.start()
        #expect(rig.model.libraryProblem?.contains("unauthorized") == true)
    }

    @Test func aGoodRefreshClearsTheProblem() async {
        let rig = TVRig(signedIn: household())
        rig.churn.answer("GET library", ["state": "unreachable", "items": [] as [Any]])
        await rig.model.start()
        #expect(rig.model.libraryProblem != nil)
        rig.churn.answer("GET library", ["state": "ok", "items": StubChurn.library])
        await rig.model.refresh()
        #expect(rig.model.libraryProblem == nil)
    }

    @Test func aFailedRefreshKeepsWhatWasShowing() async {
        let rig = await TVRig.ready()
        rig.churn.offline = true
        await rig.model.refresh()
        #expect(rig.model.libraryProblem == URLError(.notConnectedToInternet).localizedDescription)
        #expect(rig.model.library.count == 3)
        #expect(rig.model.phase == .ready)
        #expect(rig.store.saved != nil)
    }

    @Test func refreshingWithNobodySignedInDoesNothing() async {
        let rig = TVRig()
        await rig.model.refresh()
        #expect(rig.churn.requests.isEmpty)
    }

    // MARK: Top Shelf

    @Test func theTopShelfGetsContinueWatchingWithItsArtwork() async throws {
        let rig = await TVRig.ready()
        #expect(await eventually { rig.reloads.value == 1 })
        rig.churn.answer("GET library/images/j1", ["picture": true])
        rig.churn.answer("GET library/resume", ["state": "ok", "items": [
            JSON.resume("j1", title: "Arrival"),
            JSON.resume("e202", title: "The Bear", kind: "episode", position: 0, upNext: true, seriesId: "j3",
                        episodeTitle: "Pasta", season: 2, episode: 2),
        ]])
        await rig.model.refresh()
        #expect(await eventually { rig.reloads.value == 2 })
        let shelf = rig.shelf.load()
        #expect(shelf.inProgress.map(\.id) == ["j1"])
        #expect(shelf.upNext.map(\.id) == ["e202"])
        #expect(shelf.upNext.first?.subtitle == "S2, E2 · Pasta")
        let movie = try #require(shelf.inProgress.first)
        let episode = try #require(shelf.upNext.first)
        #expect(rig.shelf.hasImage(for: movie))
        // Its artwork wasn't there (404): the entry is saved anyway, without it.
        #expect(!rig.shelf.hasImage(for: episode))
        #expect(rig.churn.requested("GET library/images/j1"))
        #expect(rig.churn.requested("GET library/images/e202"))
    }

    @Test func artworkAlreadySavedIsntFetchedAgain() async {
        let rig = await TVRig.ready()
        rig.churn.answer("GET library/images/j1", ["picture": true])
        rig.churn.answer("GET library/resume", ["state": "ok", "items": [JSON.resume("j1", title: "Arrival")]])
        await rig.model.refresh()
        #expect(await eventually { rig.reloads.value == 2 })
        await rig.model.refresh()
        #expect(await eventually { rig.reloads.value == 3 })
        #expect(rig.churn.requests.filter { $0 == "GET library/images/j1" }.count == 1)
    }

    @Test func withoutTheAppGroupThereIsNoTopShelf() async throws {
        let rig = TVRig(signedIn: household(), withTopShelf: false)
        await rig.model.start()
        try await Task.sleep(for: .milliseconds(100))
        #expect(rig.reloads.value == 0)
        rig.model.signOut()
        #expect(rig.reloads.value == 1)
    }

    @Test func readyTitlesLeadTheTopShelf() async {
        let rig = TVRig(signedIn: household()) { setup in
            saveArrivals([try! searchResult(id: 329_865, title: "Arrival")], for: "sam", in: setup.defaults)
        }
        await rig.model.start()
        await rig.model.refreshDownloads()
        #expect(await eventually { rig.shelf.load().ready.map(\.id) == ["j1"] })
    }
}
