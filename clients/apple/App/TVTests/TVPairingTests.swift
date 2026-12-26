import ChurnAPI
import Foundation
import Testing
@testable import Churn

/// Pairing with a code, and choosing who is watching.
@MainActor
@Suite struct TVPairingTests {
    /// A rig showing the code ABC123 for churn.test, still waiting.
    private func showingCode(_ rig: TVRig = TVRig()) async -> TVRig {
        rig.churn.answer("POST tv/pair/start", JSON.pairStart())
        rig.churn.answer("GET tv/pair/ABC123", ["status": "pending"])
        rig.model.address = "https://churn.test"
        rig.model.connect()
        _ = await eventually {
            if case .pairing = rig.model.phase { return true }
            return false
        }
        return rig
    }

    @Test func approvingTheCodeSignsInAndOpensHome() async {
        let rig = await showingCode()
        #expect(rig.model.phase == .pairing(code: "ABC123", approveURL: URL(string: "https://churn.test/pair/ABC123")))
        rig.churn.answer("GET tv/pair/ABC123", JSON.approved())
        #expect(await eventually { rig.model.phase == .ready })
        #expect(rig.model.user?.name == "Sam")
        #expect(rig.store.saved?.people.map(\.token) == ["new-token"])
        #expect(rig.store.saved?.current?.userId == "sam")
        #expect(rig.store.saved?.baseURL == StubChurn.baseURL)
        #expect(rig.cookies.all.first?.value == "new-token")
        #expect(rig.model.pairingQR == nil)
        #expect(rig.model.tab == .home)
        #expect(rig.model.movies.count == 2)
    }

    @Test func anApprovalWithoutAUserAsksChurnWhoItIs() async {
        let rig = await showingCode()
        rig.churn.answer("GET tv/pair/ABC123", JSON.approved(user: nil))
        #expect(await eventually { rig.model.phase == .ready })
        #expect(rig.churn.requested("GET auth/session"))
        #expect(rig.store.saved?.people.first?.userId == "sam")
        #expect(rig.store.saved?.people.first?.name == "Sam")
    }

    @Test func aRefusedCodeGoesBackToTheAddress() async {
        let rig = await showingCode()
        rig.churn.answer("GET tv/pair/ABC123", ["status": "denied"])
        #expect(await eventually { rig.model.message != nil })
        #expect(rig.model.message == ChurnError.pairingDenied.localizedDescription)
        #expect(rig.model.phase == .connect)
        #expect(rig.model.pairingQR == nil)
        #expect(rig.store.saved == nil)
    }

    @Test func anExpiredCodeSaysToStartAgain() async {
        let rig = await showingCode()
        rig.churn.answer("GET tv/pair/ABC123", status: 410, ["error": ["code": "expired", "message": "Gone."]])
        #expect(await eventually { rig.model.message != nil })
        #expect(rig.model.message == ChurnError.pairingExpired.localizedDescription)
        #expect(rig.model.phase == .connect)
    }

    @Test func savingThePairingFailingSaysSo() async {
        let rig = await showingCode()
        rig.store.failsToSave = true
        rig.churn.answer("GET tv/pair/ABC123", JSON.approved())
        #expect(await eventually { rig.model.message != nil })
        #expect(rig.model.phase == .connect)
        #expect(rig.model.user == nil)
    }

    @Test func whileShowingTheCodeItSaysSoOnTheWiFi() async {
        let rig = await showingCode()
        #expect(rig.nearby.announced?.code == "ABC123")
        rig.churn.answer("GET tv/pair/ABC123", JSON.approved())
        #expect(await eventually { rig.model.phase == .ready })
        #expect(rig.nearby.announced == nil)
    }

    @Test func aRefusedOrCancelledCodeIsNoLongerAnnounced() async {
        let refused = await showingCode()
        refused.churn.answer("GET tv/pair/ABC123", ["status": "denied"])
        #expect(await eventually { refused.model.message != nil })
        #expect(refused.nearby.announced == nil)

        let cancelled = await showingCode()
        cancelled.model.cancelPairing()
        #expect(cancelled.nearby.announced == nil)
    }

    @Test func cancellingStopsWaitingForApproval() async throws {
        let rig = await showingCode()
        rig.model.cancelPairing()
        #expect(rig.model.phase == .connect)
        #expect(rig.model.pairingQR == nil)
        rig.churn.answer("GET tv/pair/ABC123", JSON.approved())
        try await Task.sleep(for: .milliseconds(150))
        #expect(rig.model.phase == .connect)
        #expect(rig.store.saved == nil)
        #expect(rig.model.message == nil)
    }

    // MARK: Adding someone

    @Test func addingSomeoneShowsACodeForTheSameChurn() async {
        let rig = await TVRig.ready()
        rig.churn.answer("POST tv/pair/start", JSON.pairStart(code: "ADD111"))
        rig.churn.answer("GET tv/pair/ADD111", ["status": "pending"])
        rig.model.message = "Old"
        rig.model.addPerson()
        #expect(rig.model.message == nil)
        #expect(await eventually {
            rig.model.phase == .pairing(code: "ADD111", approveURL: URL(string: "https://churn.test/pair/ADD111"))
        })
        // Cancelled, Sam is still watching.
        rig.model.cancelPairing()
        #expect(rig.model.phase == .ready)
        #expect(rig.model.user?.name == "Sam")
    }

    @Test func someoneAddedJoinsTheHouseholdAndWatches() async {
        let rig = await TVRig.ready()
        rig.churn.answer("POST tv/pair/start", JSON.pairStart(code: "ADD111"))
        rig.churn.answer("GET tv/pair/ADD111",
                         JSON.approved(token: "token-alex", user: ["id": "alex", "name": "Alex", "isAdmin": false]))
        rig.model.tab = .search
        rig.model.addPerson()
        #expect(await eventually { rig.model.user?.name == "Alex" && rig.model.phase == .ready })
        #expect(rig.store.saved?.people.map(\.userId) == ["sam", "alex"])
        #expect(rig.model.watching?.userId == "alex")
        #expect(rig.model.tab == .home)
        #expect(rig.cookies.all.map(\.value) == ["token-alex"])
    }

    @Test func pairingAgainAsTheSamePersonReplacesTheirToken() async {
        let rig = await TVRig.ready()
        rig.churn.answer("POST tv/pair/start", JSON.pairStart(code: "ADD111"))
        rig.churn.answer("GET tv/pair/ADD111", JSON.approved(token: "token-sam-2"))
        rig.model.addPerson()
        #expect(await eventually { rig.store.saved?.people.first?.token == "token-sam-2" })
        #expect(rig.store.saved?.people.count == 1)
    }

    @Test func addingFailingWhileSignedInStaysOnHome() async {
        let rig = await TVRig.ready()
        rig.model.addPerson()  // tv/pair/start isn't answered: 404
        #expect(await eventually { rig.model.message != nil })
        #expect(rig.model.phase == .ready)
    }

    @Test func addingWithNobodyPairedDoesNothing() {
        let rig = TVRig()
        rig.model.addPerson()
        #expect(rig.churn.requests.isEmpty)
        #expect(rig.model.phase == .launching)
    }

    @Test func cancellingWithPeoplePairedButNobodyChosenGoesToWhoIsWatching() async {
        let rig = TVRig(signedIn: nobodyChosen())
        await rig.model.start()
        rig.churn.answer("POST tv/pair/start", JSON.pairStart(code: "ADD111"))
        rig.churn.answer("GET tv/pair/ADD111", ["status": "pending"])
        rig.model.addPerson()
        #expect(await eventually { rig.model.phase != .choosing })
        rig.model.cancelPairing()
        #expect(rig.model.phase == .choosing)
    }

    // MARK: Who's watching

    @Test func choosingSomeoneSignsInAsThem() async throws {
        let rig = TVRig(signedIn: nobodyChosen())
        await rig.model.start()
        let alex = try #require(rig.model.household?.people.first { $0.userId == "alex" })
        rig.model.tab = .movies
        await rig.model.choose(alex)
        #expect(rig.model.phase == .ready)
        #expect(rig.model.watching?.userId == "alex")
        #expect(rig.store.saved?.current?.userId == "alex")
        #expect(rig.model.tab == .home)
        #expect(rig.cookies.all.map(\.value) == ["token-alex"])
    }

    @Test func choosingSomeoneElseReplacesTheSessionCookieAndClearsWhatWasShowing() async throws {
        let both = TVRig(signedIn: household([("sam", "Sam"), ("alex", "Alex")], current: "sam"))
        await both.model.start()
        both.model.searchText = "dune"
        both.model.playing = PlayRequest(itemId: "j1", title: "Arrival")
        let alex = try #require(both.model.household?.people.first { $0.userId == "alex" })
        both.churn.offline = true
        await both.model.choose(alex)
        #expect(both.cookies.all.map(\.value) == ["token-alex"])
        #expect(both.model.searchText == "")
        #expect(both.model.playing == nil)
        #expect(both.model.library.isEmpty)
    }

    @Test func choosingWithNoHouseholdDoesNothing() async {
        let rig = TVRig()
        await rig.model.choose(PairedPerson(userId: "x", name: "X", token: "t"))
        #expect(rig.model.phase == .launching)
        #expect(rig.churn.requests.isEmpty)
    }

    // MARK: Signing out

    @Test func signingOutTheOnlyPersonForgetsEverything() async {
        let rig = await TVRig.ready()
        rig.churn.answer("GET library/resume", ["state": "ok", "items": [JSON.resume("j1", title: "Arrival")]])
        await rig.model.refresh()
        #expect(await eventually { rig.reloads.value > 0 })
        let reloadsBefore = rig.reloads.value
        #expect(rig.homeCache.load(for: "sam") != nil)
        rig.model.signOut()
        #expect(rig.model.phase == .connect)
        #expect(rig.store.saved == nil)
        #expect(rig.store.deletes == 1)
        #expect(rig.model.household == nil)
        #expect(rig.model.message == nil)
        #expect(rig.model.user == nil)
        #expect(rig.model.library.isEmpty)
        #expect(rig.model.continueWatching.isEmpty)
        #expect(rig.cookies.all.isEmpty)
        #expect(rig.homeCache.load(for: "sam") == nil)
        #expect(rig.shelf.load().entries.isEmpty)
        #expect(rig.reloads.value == reloadsBefore + 1)
    }

    @Test func signingOutOneOfTwoSignsInTheOther() async {
        let rig = TVRig(signedIn: household([("sam", "Sam"), ("alex", "Alex")], current: "sam")) { setup in
            try? setup.homeCache.save(HomeSnapshot(library: [], continueWatching: []), for: "sam")
        }
        rig.churn.offline = true
        await rig.model.start()
        rig.churn.offline = false
        rig.model.signOut()
        #expect(rig.model.phase == .launching)
        #expect(rig.homeCache.load(for: "sam") == nil)
        #expect(rig.store.saved?.people.map(\.userId) == ["alex"])
        #expect(await eventually { rig.model.phase == .ready })
        #expect(rig.model.watching?.userId == "alex")
        #expect(rig.cookies.all.map(\.value) == ["token-alex"])
    }

    @Test func signingOutOneOfThreeAsksWhoIsWatching() async {
        let rig = TVRig(signedIn: household([("sam", "Sam"), ("alex", "Alex"), ("kim", "Kim")], current: "sam"))
        await rig.model.start()
        rig.model.signOut()
        #expect(rig.model.phase == .choosing)
        #expect(rig.store.saved?.people.map(\.userId) == ["alex", "kim"])
        #expect(rig.model.message == nil)
        #expect(rig.model.user == nil)
    }

    @Test func signingOutWithNobodyChosenForgetsEveryone() async {
        let rig = TVRig(signedIn: nobodyChosen())
        await rig.model.start()
        rig.model.signOut()
        #expect(rig.model.phase == .connect)
        #expect(rig.store.saved == nil)
    }

    @Test func churnRefusingTheTokenOnRefreshUnpairs() async {
        let rig = await TVRig.ready()
        rig.churn.answer("GET library", status: 401, ["error": ["code": "unauthorized", "message": "No."]])
        await rig.model.refresh()
        #expect(rig.model.phase == .connect)
        #expect(rig.store.saved == nil)
        #expect(rig.model.message?.contains("Sam") == true)
    }

    @Test func churnRefusingOneOfTwoOnRefreshSignsInTheOther() async {
        let rig = TVRig(signedIn: household([("sam", "Sam"), ("alex", "Alex")], current: "sam"))
        await rig.model.start()
        rig.churn.answer("GET library", status: 401, ["error": ["code": "unauthorized", "message": "No."]])
        rig.churn.offline = false
        await rig.model.refresh()
        #expect(rig.store.saved?.people.map(\.userId) == ["alex"])
        #expect(rig.model.message?.contains("Sam") == true)
        #expect(rig.model.phase == .launching)
        // Alex is refused too (the stub doesn't tell tokens apart), so everyone goes.
        #expect(await eventually { rig.model.phase == .connect })
    }
}
