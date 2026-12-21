import ChurnAPI
import SwiftUI
import Foundation
import Testing
@testable import Churn

/// Top Shelf links, Siri, Search and playing.
@MainActor
@Suite struct TVLinksTests {
    /// Signed in, with Arrival half watched and The Bear's next episode up.
    private func watching() async -> TVRig {
        let rig = TVRig(signedIn: household())
        rig.churn.answer("GET library/resume", ["state": "ok", "items": [
            JSON.resume("j1", title: "Arrival"),
            JSON.resume("e202", title: "The Bear", kind: "episode", position: 0, upNext: true, seriesId: "j3",
                        episodeTitle: "Pasta", season: 2, episode: 2),
        ]])
        await rig.model.start()
        return rig
    }

    // MARK: Links

    @Test func aPlayLinkPlaysTheMovie() async {
        let rig = await watching()
        rig.model.open(.play(itemId: "j1"))
        #expect(rig.model.playing == PlayRequest(itemId: "j1", title: "Arrival"))
        #expect(rig.model.playing?.startSeconds == nil)
    }

    @Test func aPlayLinkForAnEpisodeUsesTheEpisodeName() async {
        let rig = await watching()
        rig.model.open(.play(itemId: "e202"))
        #expect(rig.model.playing?.itemId == "e202")
        #expect(rig.model.playing?.title == "Pasta")
    }

    @Test func aPlayLinkForSomethingUnknownStillPlaysIt() async {
        let rig = await watching()
        rig.model.open(.play(itemId: "zzz"))
        #expect(rig.model.playing == PlayRequest(itemId: "zzz", title: ""))
    }

    @Test func aPlayLinkForAShowOpensItsPage() async {
        let rig = await watching()
        rig.model.tab = .search
        rig.model.playing = PlayRequest(itemId: "j1", title: "Arrival")
        rig.model.open(.play(itemId: "j3"))
        #expect(rig.model.playing == nil)
        #expect(rig.model.tab == .home)
        #expect(rig.model.homePath.count == 1)
    }

    @Test func aTitleLinkOpensThePage() async {
        let rig = await watching()
        rig.model.tab = .movies
        rig.model.open(.title(itemId: "j2"))
        #expect(rig.model.tab == .home)
        #expect(rig.model.homePath == NavigationPath([rig.model.library[1]]))
    }

    @Test func aTitleLinkForSomethingNotInTheLibraryDoesNothing() async {
        let rig = await watching()
        rig.model.open(.title(itemId: "zzz"))
        #expect(rig.model.homePath.isEmpty)
        #expect(rig.model.playing == nil)
    }

    @Test func aLinkBeforeSigningInOpensOnceSignedIn() async {
        let rig = TVRig(signedIn: household())
        rig.model.open(.play(itemId: "j2"))
        #expect(rig.model.playing == nil)
        await rig.model.start()
        #expect(rig.model.playing == PlayRequest(itemId: "j2", title: "Paddington 2"))
    }

    // MARK: Search

    @Test func searchOpensFilledIn() async {
        let rig = await watching()
        rig.model.playing = PlayRequest(itemId: "j1", title: "Arrival")
        rig.model.showSearch("Paddington")
        #expect(rig.model.tab == .search)
        #expect(rig.model.searchText == "Paddington")
        #expect(rig.model.playing == nil)
        rig.model.showSearch()
        #expect(rig.model.searchText == "")
    }

    @Test func aSearchBeforeSigningInOpensOnceSignedIn() async {
        let rig = TVRig(signedIn: household())
        rig.model.showSearch("Dune")
        #expect(rig.model.tab == .home)
        await rig.model.start()
        #expect(rig.model.tab == .search)
        #expect(rig.model.searchText == "Dune")
    }

    @Test func anEmptySearchBeforeSigningInIsntKept() async {
        let rig = TVRig(signedIn: household())
        rig.model.showSearch()
        await rig.model.start()
        #expect(rig.model.tab == .home)
    }

    // MARK: Siri

    @Test func playingAMovieByName() async {
        let rig = await watching()
        rig.model.playSpoken("paddington")
        #expect(rig.model.playing == PlayRequest(itemId: "j2", title: "Paddington 2"))
    }

    @Test func playingAShowPlaysItsNextEpisode() async {
        let rig = await watching()
        rig.model.playSpoken("The Bear")
        #expect(rig.model.playing == PlayRequest(itemId: "e202", title: "Pasta"))
    }

    @Test func playingAShowWithNothingStartedOpensItsPage() async {
        let rig = await TVRig.ready()
        rig.model.playSpoken("bear")
        #expect(rig.model.playing == nil)
        #expect(rig.model.homePath.count == 1)
        #expect(rig.model.tab == .home)
    }

    @Test func somethingNotInTheLibraryIsSearchedFor() async {
        let rig = await watching()
        rig.model.playSpoken("Dune")
        #expect(rig.model.playing == nil)
        #expect(rig.model.tab == .search)
        #expect(rig.model.searchText == "Dune")
    }

    @Test func aKindPicksBetweenAMovieAndAShowOfTheSameName() async {
        let rig = TVRig(signedIn: household())
        rig.churn.answer("GET library", ["state": "ok", "items": [
            ["id": "m", "name": "Fargo", "type": "Movie", "year": 1996],
            ["id": "s", "name": "Fargo", "type": "Series", "year": 2014],
        ]])
        await rig.model.start()
        rig.model.playSpoken("Fargo", kind: .movie)
        #expect(rig.model.playing?.itemId == "m")
        rig.model.playing = nil
        rig.model.playSpoken("Fargo", kind: .series)
        #expect(rig.model.playing == nil)
        #expect(rig.model.homePath.count == 1)
    }

    @Test func aRequestBeforeSigningInPlaysOnceSignedIn() async {
        let rig = TVRig(signedIn: household())
        rig.model.playSpoken("Arrival")
        #expect(rig.model.playing == nil)
        await rig.model.start()
        #expect(rig.model.playing?.itemId == "j1")
    }

    // MARK: Resuming

    @Test func aMovieResumesOnlyWhenStartedAndNotUpNext() async {
        let rig = TVRig(signedIn: household())
        rig.churn.answer("GET library/resume", ["state": "ok", "items": [
            JSON.resume("j1", title: "Arrival"),
            JSON.resume("j2", title: "Paddington 2", position: 0),
            JSON.resume("e202", title: "The Bear", kind: "episode", upNext: true, seriesId: "j3"),
        ]])
        await rig.model.start()
        #expect(rig.model.resumeItem(for: "j1")?.id == "j1")
        #expect(rig.model.resumeItem(for: "j2") == nil)
        #expect(rig.model.resumeItem(for: "e202") == nil)
        #expect(rig.model.resumeItem(for: "zzz") == nil)
        #expect(rig.model.resumeItem(forSeries: "j3")?.id == "e202")
        #expect(rig.model.resumeItem(forSeries: "j9") == nil)
    }

    @Test func imageURLsNeedSomeoneSignedIn() async {
        #expect(TVRig().model.imageURL("j1", width: 300) == nil)
        let rig = await TVRig.ready()
        let url = rig.model.imageURL("j1", .backdrop, width: 300)
        #expect(url?.path() == "/api/v1/library/images/j1")
        #expect(url?.query()?.contains("type=Backdrop") == true)
        #expect(url?.query()?.contains("maxWidth=300") == true)
    }
}
