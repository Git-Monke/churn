import ChurnAPI
import Foundation
import Testing
@testable import Churn

@MainActor
@Suite struct PhoneStartTests {
    @Test func aSavedSignInOpensTheLibrary() async {
        let rig = await PhoneRig.ready()
        #expect(rig.model.phase == .ready)
        #expect(rig.model.user?.name == "Sam")
        #expect(rig.model.movies.map(\.name) == ["Arrival", "Paddington 2"])
        #expect(rig.model.shows.map(\.name) == ["The Bear"])
        #expect(rig.model.reachable)
        #expect(rig.cookies.all.map(\.name) == ["churn_session"])
        #expect(rig.cookies.all.first?.value == "token-sam")
    }

    @Test func aRevokedSignInAsksToSignInAgain() async {
        let rig = PhoneRig(signedIn: household())
        rig.churn.answer("GET auth/session", status: 401, ["error": ["code": "unauthorized", "message": "No."]])
        await rig.model.start()
        #expect(rig.model.phase == .signIn(StubChurn.baseURL))
        #expect(rig.store.saved == nil)
        #expect(rig.model.client == nil)
        #expect(rig.model.message?.contains("signed out") == true)
    }

    @Test func aSessionThatIsNotSignedInCountsAsRevoked() async {
        let rig = PhoneRig(signedIn: household())
        rig.churn.answer("GET auth/session", ["authenticated": false])
        await rig.model.start()
        #expect(rig.model.phase == .signIn(StubChurn.baseURL))
        #expect(rig.store.saved == nil)
    }

    @Test func offlineKeepsTheSignInAndOpens() async {
        let rig = PhoneRig(signedIn: household())
        rig.churn.offline = true
        await rig.model.start()
        #expect(rig.model.phase == .ready)
        #expect(rig.store.saved != nil)
        #expect(rig.model.reachable == false)
        #expect(rig.model.library.isEmpty)
    }

    @Test func startRunsOnce() async {
        let rig = await PhoneRig.ready()
        let before = rig.churn.requests.count
        await rig.model.start()
        #expect(rig.churn.requests.count == before)
    }

    @Test func withoutASignInItFindsChurnByItself() async {
        let rig = PhoneRig(builtInServer: "https://churn.test")
        await rig.model.start()
        #expect(rig.model.phase == .signIn(StubChurn.baseURL))
    }

    @Test func theSavedAddressIsTriedBeforeTheBuiltInOne() async {
        let rig = PhoneRig(builtInServer: "https://builtin.test", savedAddress: "https://saved.test")
        await rig.model.start()
        #expect(rig.model.phase == .signIn(URL(string: "https://saved.test")!))
    }

    @Test func aNewDeviceTriesTheAddressThePersonsOtherDevicesUse() async {
        let rig = PhoneRig(builtInServer: "https://builtin.test", cloudAddress: "https://icloud.test")
        #expect(rig.model.address == "https://icloud.test")
        await rig.model.start()
        #expect(rig.model.phase == .signIn(URL(string: "https://icloud.test")!))
    }

    @Test func thisDevicesOwnAddressComesBeforeICloud() async {
        let rig = PhoneRig(savedAddress: "https://saved.test", cloudAddress: "https://icloud.test")
        await rig.model.start()
        #expect(rig.model.phase == .signIn(URL(string: "https://saved.test")!))
    }

    @Test func anUnreachableAddressFallsBackToTheNext() async {
        let rig = PhoneRig(builtInServer: "https://builtin.test", savedAddress: "https://saved.test")
        rig.churn.unreachableHosts = ["saved.test"]
        await rig.model.start()
        #expect(rig.model.phase == .signIn(URL(string: "https://builtin.test")!))
    }

    @Test func notFoundAsksForTheAddress() async {
        let rig = PhoneRig()
        rig.churn.offline = true
        await rig.model.start()
        #expect(rig.model.phase == .address)
    }

    @Test func somethingThatIsNotChurnIsNotFound() async {
        let rig = PhoneRig(builtInServer: "https://churn.test")
        rig.churn.forget("GET meta")
        await rig.model.start()
        #expect(rig.model.phase == .address)
    }

    @Test func theDemoStartsSignedOutAtTheDemoChurn() async {
        let rig = PhoneRig(signedIn: household(), demo: true)
        await rig.model.start()
        #expect(rig.model.phase == .signIn(Demo.baseURL))
        #expect(rig.store.saved == nil)
    }
}

@MainActor
@Suite struct PhoneAddressTests {
    @Test func aTypedAddressIsFound() async {
        let rig = PhoneRig()
        rig.model.address = "churn.test"
        await rig.model.connect()
        #expect(rig.model.phase == .signIn(StubChurn.baseURL))
        #expect(rig.model.message == nil)
    }

    @Test func anInvalidAddressSaysSo() async {
        let rig = PhoneRig()
        rig.model.phase = .address
        rig.model.address = "   "
        await rig.model.connect()
        #expect(rig.model.phase == .address)
        #expect(rig.model.message == ChurnError.invalidAddress.localizedDescription)
    }

    @Test func anUnreachableAddressSaysSo() async {
        let rig = PhoneRig()
        rig.churn.offline = true
        rig.model.address = "churn.test"
        await rig.model.connect()
        #expect(rig.model.phase == .address)
        #expect(rig.model.message?.contains("Couldn't reach") == true)
    }

    @Test func changingServerGoesBackToTheAddress() {
        let rig = PhoneRig()
        rig.model.phase = .signIn(StubChurn.baseURL)
        rig.model.message = "Old"
        rig.model.changeServer()
        #expect(rig.model.phase == .address)
        #expect(rig.model.message == nil)
    }
}

@MainActor
@Suite struct PhonePairingTests {
    private func rigAtSignIn() -> PhoneRig {
        let rig = PhoneRig()
        rig.model.phase = .signIn(StubChurn.baseURL)
        rig.churn.answer("POST tv/pair/start", Fixture.pairing())
        return rig
    }

    @Test func approvingSignsInAndSavesIt() async {
        let rig = rigAtSignIn()
        rig.churn.answer("GET tv/pair/ABC123", Fixture.approved)
        let page = FakeApprovalPage()
        rig.model.signIn(presenting: page)
        #expect(await eventually { rig.model.phase == .ready && !rig.model.library.isEmpty })
        #expect(page.opened == [URL(string: "https://churn.test/pair/ABC123")!])
        #expect(rig.store.saved?.current?.token == "new-token")
        #expect(rig.store.saved?.current?.userId == "sam")
        #expect(rig.defaults.string(forKey: "serverAddress") == "https://churn.test")
        #expect(rig.cloud.string(forKey: "serverAddress") == "https://churn.test")
        #expect(rig.model.user?.name == "Sam")
        #expect(rig.model.library.count == 3)
    }

    @Test func approvalWithoutAUserAsksChurnWhoItIs() async {
        let rig = rigAtSignIn()
        rig.churn.answer("GET tv/pair/ABC123", ["status": "approved", "token": "new-token"])
        rig.model.signIn(presenting: FakeApprovalPage())
        #expect(await eventually { rig.model.phase == .ready })
        #expect(rig.model.user?.id == "sam")
        #expect(rig.churn.requested("GET auth/session"))
    }

    @Test func aRefusalSaysSoAndStaysOnSignIn() async {
        let rig = rigAtSignIn()
        rig.churn.answer("GET tv/pair/ABC123", ["status": "denied"])
        rig.model.signIn(presenting: FakeApprovalPage())
        #expect(await eventually { rig.model.message != nil })
        #expect(rig.model.phase == .signIn(StubChurn.baseURL))
        #expect(rig.model.message == ChurnError.pairingDenied.localizedDescription)
        #expect(rig.store.saved == nil)
    }

    @Test func anExpiredCodeSaysSo() async {
        let rig = rigAtSignIn()
        rig.churn.answer("GET tv/pair/ABC123", status: 410, ["error": ["code": "expired", "message": "Gone."]])
        rig.model.signIn(presenting: FakeApprovalPage())
        #expect(await eventually { rig.model.message != nil })
        #expect(rig.model.message == ChurnError.pairingExpired.localizedDescription)
    }

    // Fixture.pairing polls every second. Advance one poll and the
    // three-second grace period independently, without a busy polling loop.
    private struct PairingClock: Sendable {
        let poll = AsyncStream.makeStream(of: Void.self)
        let deadline = AsyncStream.makeStream(of: Void.self)

        func wait(_ delay: Duration) async throws {
            #expect(delay == .seconds(1) || delay == .seconds(3))
            let ticks = delay == .seconds(1) ? poll.stream : deadline.stream
            for await _ in ticks { return }
            throw CancellationError()
        }
    }

    private func pendingApproval(_ page: FakeApprovalPage) async -> PhoneRig {
        let clock = PairingClock()
        let rig = PhoneRig(wait: clock.wait)
        rig.model.phase = .signIn(StubChurn.baseURL)
        rig.churn.answer("POST tv/pair/start", Fixture.pairing())
        rig.churn.answer("GET tv/pair/ABC123", ["status": "pending"])
        rig.model.signIn(presenting: page)
        clock.poll.continuation.yield()
        #expect(await eventually {
            !page.opened.isEmpty && rig.churn.requested("GET tv/pair/ABC123")
        })
        #expect(rig.model.phase == .approving(StubChurn.baseURL))
        clock.deadline.continuation.yield()
        #expect(await eventually { rig.model.phase == .signIn(StubChurn.baseURL) })
        return rig
    }

    @Test func closingThePageGoesBackToSignIn() async {
        let page = FakeApprovalPage()
        page.closes = true
        let rig = await pendingApproval(page)
        #expect(rig.model.message == nil)
        #expect(rig.store.saved == nil)
    }

    @Test func churnsOneStepPageSignsInWithTheTokenInTheFragment() async {
        let clock = PairingClock()
        let rig = PhoneRig(wait: clock.wait)
        clock.poll.continuation.yield()
        rig.model.phase = .signIn(StubChurn.baseURL)
        var start = Fixture.pairing()
        start["signInPath"] = "/#/sign-in-device?code=ABC123"
        rig.churn.answer("POST tv/pair/start", start)
        rig.churn.answer("GET tv/pair/ABC123", Fixture.approved)
        let page = FakeApprovalPage()
        page.signsIn = true
        rig.model.signIn(presenting: page)
        #expect(await eventually { rig.model.phase == .ready })
        #expect(page.opened == [URL(string: "https://churn.test/#/sign-in-device?code=ABC123&token=poll")!])
        #expect(rig.store.saved?.current?.token == "new-token")
    }

    @Test func signedInByThePageButNeverApprovedSaysSo() async {
        let page = FakeApprovalPage()
        page.signsIn = true
        let rig = await pendingApproval(page)
        #expect(rig.model.message != nil)
        #expect(rig.store.saved == nil)
    }

    @Test func churnRefusingToStartSaysWhy() async {
        let rig = PhoneRig()
        rig.model.phase = .signIn(StubChurn.baseURL)
        rig.churn.answer("POST tv/pair/start", status: 500, ["error": ["code": "boom", "message": "Broken."]])
        rig.model.signIn(presenting: FakeApprovalPage())
        #expect(await eventually { rig.model.message != nil })
        #expect(rig.model.phase == .signIn(StubChurn.baseURL))
    }

    @Test func signingInOnlyStartsFromSignIn() async {
        let rig = PhoneRig()
        rig.model.phase = .address
        rig.model.signIn(presenting: FakeApprovalPage())
        try? await Task.sleep(for: .milliseconds(50))
        #expect(!rig.churn.requested("POST tv/pair/start"))
    }

    @Test func changingServerStopsAPairing() async {
        let rig = rigAtSignIn()
        rig.churn.answer("GET tv/pair/ABC123", ["status": "pending"])
        rig.model.signIn(presenting: FakeApprovalPage())
        #expect(await eventually { rig.model.phase == .approving(StubChurn.baseURL) })
        rig.model.changeServer()
        rig.churn.answer("GET tv/pair/ABC123", Fixture.approved)
        try? await Task.sleep(for: .milliseconds(100))
        #expect(rig.model.phase == .address)
        #expect(rig.store.saved == nil)
    }

    @Test func theDemoSavesNothing() async {
        let rig = PhoneRig(demo: true)
        rig.model.phase = .signIn(StubChurn.baseURL)
        rig.churn.answer("POST tv/pair/start", Fixture.pairing())
        rig.churn.answer("GET tv/pair/ABC123", Fixture.approved)
        let page = FakeApprovalPage()
        rig.model.signIn(presenting: page)
        #expect(await eventually { rig.model.phase == .ready && !rig.model.library.isEmpty })
        #expect(page.opened.isEmpty)
        #expect(rig.store.saved == nil)
    }
}

@MainActor
@Suite struct SignInFromPhoneTests {
    private func rigAtSignIn() -> PhoneRig {
        let rig = PhoneRig()
        rig.model.phase = .signIn(StubChurn.baseURL)
        rig.churn.answer("POST tv/pair/start", Fixture.pairing())
        rig.churn.answer("GET tv/pair/ABC123", ["status": "pending"])
        return rig
    }

    @Test func itAsksThePhonesAndShowsTheCodeUntilOneAllowsIt() async {
        let rig = rigAtSignIn()
        rig.model.signInFromPhone()
        #expect(await eventually { rig.model.phase == .waitingForPhone(StubChurn.baseURL, code: "ABC123") })
        #expect(rig.churn.body(of: "POST tv/pair/start")?["askPhones"] as? Bool == true)
        rig.churn.answer("GET tv/pair/ABC123", Fixture.approved)
        #expect(await eventually { rig.model.phase == .ready })
        #expect(rig.store.saved?.current?.token == "new-token")
        #expect(rig.model.user?.name == "Sam")
    }

    @Test func aRefusalSaysTheIPhoneDidNotAllowIt() async {
        let rig = rigAtSignIn()
        rig.churn.answer("GET tv/pair/ABC123", ["status": "denied"])
        rig.model.signInFromPhone()
        #expect(await eventually { rig.model.message != nil })
        #expect(rig.model.phase == .signIn(StubChurn.baseURL))
        #expect(rig.model.message?.contains("didn't allow") == true)
        #expect(rig.store.saved == nil)
    }

    @Test func anExpiredCodeSaysSo() async {
        let rig = rigAtSignIn()
        rig.churn.answer("GET tv/pair/ABC123", status: 410, ["error": ["code": "expired", "message": "Gone."]])
        rig.model.signInFromPhone()
        #expect(await eventually { rig.model.message != nil })
        #expect(rig.model.message == ChurnError.pairingExpired.localizedDescription)
        #expect(rig.model.phase == .signIn(StubChurn.baseURL))
    }

    @Test func cancellingStopsWaitingAndAnApprovalLaterSignsNothingIn() async {
        let rig = rigAtSignIn()
        rig.model.signInFromPhone()
        #expect(await eventually { rig.model.phase == .waitingForPhone(StubChurn.baseURL, code: "ABC123") })
        rig.model.stopWaitingForPhone()
        #expect(rig.model.phase == .signIn(StubChurn.baseURL))
        rig.churn.answer("GET tv/pair/ABC123", Fixture.approved)
        try? await Task.sleep(for: .milliseconds(100))
        #expect(rig.model.phase == .signIn(StubChurn.baseURL))
        #expect(rig.store.saved == nil)
        #expect(rig.model.message == nil)
    }

    @Test func cancellingAndTryingAgainAtOnceKeepsWaiting() async {
        let rig = rigAtSignIn()
        rig.model.signInFromPhone()
        #expect(await eventually { rig.model.phase == .waitingForPhone(StubChurn.baseURL, code: "ABC123") })
        rig.churn.answer("POST tv/pair/start", Fixture.pairing("XYZ789"))
        rig.churn.answer("GET tv/pair/XYZ789", ["status": "pending"])
        rig.model.stopWaitingForPhone()
        rig.model.signInFromPhone()
        #expect(await eventually { rig.model.phase == .waitingForPhone(StubChurn.baseURL, code: "XYZ789") })
        // The first attempt unwinding later doesn't take the screen back.
        try? await Task.sleep(for: .milliseconds(200))
        #expect(rig.model.phase == .waitingForPhone(StubChurn.baseURL, code: "XYZ789"))
        #expect(rig.model.message == nil)
    }

    @Test func itOnlyStartsFromSignIn() async {
        let rig = PhoneRig()
        rig.model.phase = .address
        rig.model.signInFromPhone()
        try? await Task.sleep(for: .milliseconds(50))
        #expect(!rig.churn.requested("POST tv/pair/start"))
    }

    @Test func signingInWithAPasskeyDoesNotAskThePhones() async {
        let rig = rigAtSignIn()
        rig.model.signIn(presenting: FakeApprovalPage())
        #expect(await eventually { rig.churn.requested("POST tv/pair/start") })
        #expect(rig.churn.body(of: "POST tv/pair/start")?["askPhones"] == nil)
    }
}

@MainActor
@Suite struct PhoneSignOutTests {
    @Test func signingOutForgetsEverything() async {
        let rig = await PhoneRig.ready()
        rig.model.play(PlayRequest(itemId: "j1", title: "Arrival"))
        rig.model.signOut()
        #expect(rig.model.phase == .address)
        #expect(rig.model.client == nil)
        #expect(rig.model.user == nil)
        #expect(rig.model.library.isEmpty && rig.model.movies.isEmpty && rig.model.shows.isEmpty)
        #expect(rig.model.continueWatching.isEmpty)
        #expect(rig.model.playing == nil)
        #expect(rig.model.arrivals.items.isEmpty)
        #expect(rig.store.saved == nil)
        #expect(rig.cookies.all.isEmpty)
        #expect(rig.notices.clears == 1)
        #expect(rig.notices.checks == [false])
        #expect(await eventually { rig.activity.ends == 1 })
        // Churn stops pushing to this device's Live Activity.
        #expect(await eventually { rig.churn.requested("DELETE live-activity") })
    }

    @Test func theDemoGoesBackToItsSignIn() async {
        let rig = PhoneRig(demo: true)
        rig.model.signOut()
        #expect(rig.model.phase == .signIn(Demo.baseURL))
    }
}
