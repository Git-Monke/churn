import ChurnAPI
import Foundation
import Testing
@testable import Churn

/// Links, Siri, Spotlight and Handoff: where they take the app.
@MainActor
@Suite struct DestinationTests {
    private func item(_ rig: PhoneRig, _ id: String) -> ChurnAPI.LibraryItem {
        rig.model.library.first { $0.id == id }!
    }

    @Test func aPlayLinkPlaysAMovie() async {
        let rig = await PhoneRig.ready()
        rig.model.open(.play(itemId: "j1"))
        #expect(rig.model.playing?.itemId == "j1")
        #expect(rig.model.playing?.title == "Arrival")
        #expect(rig.model.destination == nil)
    }

    @Test func aPlayLinkToAShowOpensItsPage() async {
        let rig = await PhoneRig.ready()
        rig.model.open(.play(itemId: "j3"))
        #expect(rig.model.playing == nil)
        #expect(rig.model.destination == .page(item(rig, "j3")))
    }

    @Test func aTitleLinkOpensThePage() async {
        let rig = await PhoneRig.ready()
        rig.model.open(.title(itemId: "j2"))
        #expect(rig.model.destination == .page(item(rig, "j2")))
        rig.model.destination = nil
        rig.model.open(.title(itemId: "gone"))
        #expect(rig.model.destination == nil)
    }

    // Cold launch: Home shows before the first look at the library ends, and
    // a link arriving then used to find nothing.
    @Test func aLinkWhileTheLibraryIsLoadingWaitsForIt() async {
        let rig = PhoneRig(signedIn: household())
        async let started: Void = rig.model.start()
        while rig.model.phase != .ready { await Task.yield() }
        rig.model.open(.title(itemId: "j2"))
        await started
        #expect(rig.model.destination == .page(item(rig, "j2")))
    }

    @Test func afterSigningOutLinksWaitAgain() async {
        let rig = await PhoneRig.ready()
        rig.model.signOut()
        var ran = false
        rig.model.onceReady { ran = true }
        #expect(!ran)
    }

    @Test func signingOutDuringTheFirstLookKeepsLinksWaiting() async {
        let rig = PhoneRig(signedIn: household())
        async let started: Void = rig.model.start()
        while rig.model.phase != .ready { await Task.yield() }
        rig.model.signOut()
        var ran = false
        rig.model.onceReady { ran = true }
        await started
        #expect(!ran)
    }

    @Test func anOfflineLaunchStillRunsWhatWasWaiting() async {
        let rig = PhoneRig(signedIn: household())
        rig.churn.offline = true
        var ran = false
        rig.model.onceReady { ran = true }
        await rig.model.start()
        #expect(ran)
    }

    @Test func aLinkBeforeSigningInWaitsForTheLibrary() async {
        let rig = PhoneRig(signedIn: household())
        rig.model.open(.title(itemId: "j1"))
        #expect(rig.model.destination == nil)
        await rig.model.start()
        #expect(rig.model.destination?.isPage(of: "j1") == true)
    }

    @Test func signingOutForgetsWhereItWasGoing() async {
        let rig = await PhoneRig.ready()
        rig.model.showOnItsWay()
        rig.model.signOut()
        #expect(rig.model.destination == nil)
    }

    @Test func spokenTitlePlaysAMovie() async {
        let rig = await PhoneRig.ready()
        rig.model.playSpoken("arrival")
        #expect(rig.model.playing?.itemId == "j1")
    }

    @Test func spokenShowPlaysItsEpisodeInProgress() async {
        let rig = await PhoneRig.ready()
        rig.churn.answer("GET library/resume", ["state": "ok", "items": [Fixture.resume("e1", series: "j3")]])
        await rig.model.refresh()
        rig.model.playSpoken("the bear")
        #expect(rig.model.playing?.itemId == "e1")
    }

    @Test func spokenShowWithNothingStartedOpensItsPage() async {
        let rig = await PhoneRig.ready()
        rig.model.playSpoken("the bear")
        #expect(rig.model.playing == nil)
        #expect(rig.model.destination == .page(item(rig, "j3")))
    }

    @Test func anUnknownSpokenTitleSearches() async {
        let rig = await PhoneRig.ready()
        rig.model.playSpoken("dune")
        #expect(rig.model.playing == nil)
        #expect(rig.model.destination == .search("dune"))
    }

    @Test func searchAndOnItsWay() async {
        let rig = await PhoneRig.ready()
        rig.model.showSearch("heat")
        #expect(rig.model.destination == .search("heat"))
        rig.model.showOnItsWay()
        #expect(rig.model.destination == .onItsWay)
    }

    // MARK: Handoff

    @Test func activitiesNeedASignIn() {
        let rig = PhoneRig()
        #expect(rig.model.activity(forTitle: "j1") == nil)
        #expect(rig.model.activity(watching: PlayRequest(itemId: "j1", title: "Arrival"), at: 10) == nil)
    }

    @Test func aTitleHandedOffOpensThePage() async {
        let rig = await PhoneRig.ready()
        let handoff = try! #require(rig.model.activity(forTitle: "j2"))
        #expect(rig.model.continueActivity(type: handoff.type, userInfo: handoff.userInfo))
        #expect(rig.model.destination == .page(item(rig, "j2")))
    }

    @Test func watchingHandedOffPlaysFromThatPoint() async {
        let rig = await PhoneRig.ready()
        let handoff = try! #require(rig.model.activity(watching: PlayRequest(itemId: "j1", title: "Arrival"), at: 754))
        #expect(rig.model.continueActivity(type: handoff.type, userInfo: handoff.userInfo))
        #expect(rig.model.playing?.itemId == "j1")
        #expect(rig.model.playing?.startSeconds == 754)
    }

    @Test func anotherChurnsActivityIsRefused() async {
        let rig = await PhoneRig.ready()
        let other = ChurnActivity(.title(itemId: "j1"), server: URL(string: "https://elsewhere.example")!)
        #expect(!rig.model.continueActivity(type: other.type, userInfo: other.userInfo))
        #expect(rig.model.destination == nil)
    }

    @Test func notChurnsActivityIsRefused() async {
        let rig = await PhoneRig.ready()
        #expect(!rig.model.continueActivity(type: "com.example.other", userInfo: ["server": "x", "itemId": "j1"]))
        #expect(!rig.model.continueActivity(type: ChurnActivity.titleType, userInfo: nil))
        #expect(!rig.model.continueActivity(type: ChurnActivity.titleType, userInfo: ["server": "https://a.example"]))
    }

    @Test func activityRoundTrips() {
        let server = URL(string: "https://churn.example:8443")!
        let watching = ChurnActivity(.watching(PlayRequest(itemId: "e1", title: "Pilot", startSeconds: 30), seconds: 30),
                                     server: server)
        #expect(ChurnActivity(type: watching.type, userInfo: watching.userInfo) == watching)
        let title = ChurnActivity(.title(itemId: "j1"), server: server)
        #expect(ChurnActivity(type: title.type, userInfo: title.userInfo) == title)
    }

    @Test func sameChurnIgnoresSchemeButNotPort() {
        let https = URL(string: "https://churn.example")!
        #expect(ChurnActivity.sameChurn(https, URL(string: "http://CHURN.example/x")!))
        #expect(!ChurnActivity.sameChurn(https, URL(string: "https://churn.example:4000")!))
        #expect(!ChurnActivity.sameChurn(https, URL(string: "https://other.example")!))
    }

    // MARK: Spotlight

    @Test func theLibraryGoesToSpotlightAndLeavesOnSignOut() async {
        let rig = await PhoneRig.ready()
        #expect(rig.spotlight.updates.last == ["j1", "j2", "j3"])
        rig.model.signOut()
        for _ in 0..<50 where rig.spotlight.removals == 0 { await Task.yield() }
        #expect(rig.spotlight.removals == 1)
    }
}

private extension Destination {
    func isPage(of id: String) -> Bool {
        if case let .page(item) = self { item.id == id } else { false }
    }
}
