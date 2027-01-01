import ChurnAPI
import Foundation
import Testing
@testable import Churn

/// Launching, finding Churn and typing its address.
@MainActor
@Suite struct TVStartTests {
    // MARK: Nobody paired

    @Test func withNobodyPairedItFindsChurnAndShowsACode() async {
        let rig = TVRig()
        rig.churn.answer("POST tv/pair/start", JSON.pairStart())
        rig.churn.answer("GET tv/pair/ABC123", ["status": "pending"])
        await rig.model.start()
        #expect(rig.model.phase != .launching)
        #expect(await eventually { rig.model.phase == .pairing(code: "ABC123", approveURL: URL(string: "http://churn/pair/ABC123")) })
        #expect(rig.model.address == "http://churn")
        #expect(rig.defaults.string(forKey: "serverAddress") == "http://churn")
        #expect(rig.cloud.string(forKey: "serverAddress") == "http://churn")
        #expect(rig.model.pairingQR != nil)
        #expect(rig.model.discovering == false)
        rig.model.cancelPairing()
    }

    @Test func discoveryTriesTheSavedAddressThenTheBuiltInOneThenTheTailnet() async {
        let rig = TVRig(builtInServer: "https://built.test", savedAddress: "https://saved.test")
        rig.churn.forget("GET meta")
        await rig.model.start()
        #expect(await eventually { !rig.model.discovering })
        var order: [String] = []
        for host in rig.transport.hosts where order.last != host { order.append(host) }
        #expect(order == ["saved.test", "built.test", "churn"])
        #expect(rig.model.address == "https://saved.test")
    }

    @Test func findingNothingLeavesTheAddressToTypeWithoutComplaining() async {
        let rig = TVRig()
        rig.churn.offline = true
        await rig.model.start()
        #expect(rig.model.phase == .connect)
        #expect(await eventually { !rig.model.discovering })
        #expect(rig.model.phase == .connect)
        #expect(rig.model.message == nil)
        #expect(!rig.churn.requested("POST tv/pair/start"))
    }

    @Test func stoppingDiscoveryPairsWithNothing() async throws {
        let rig = TVRig()
        rig.churn.answer("POST tv/pair/start", JSON.pairStart())
        await rig.model.start()
        rig.model.stopDiscovering()
        #expect(rig.model.discovering == false)
        try await Task.sleep(for: .milliseconds(200))
        #expect(rig.model.phase == .connect)
        #expect(!rig.churn.requested("POST tv/pair/start"))
    }

    // MARK: Typing an address

    @Test func anAddressThatIsntOneSaysSo() async {
        let rig = TVRig()
        rig.model.address = "not an address"
        rig.model.connect()
        #expect(rig.model.message == ChurnError.invalidAddress.localizedDescription)
        #expect(rig.model.discovering == false)
        #expect(rig.churn.requests.isEmpty)
    }

    @Test func aTypedAddressPairsAndIsRemembered() async {
        let rig = TVRig()
        rig.churn.answer("POST tv/pair/start", JSON.pairStart(code: "XYZ789"))
        rig.churn.answer("GET tv/pair/XYZ789", ["status": "pending"])
        rig.model.address = "churn.test"
        rig.model.connect()
        #expect(rig.model.discovering)
        #expect(await eventually {
            rig.model.phase == .pairing(code: "XYZ789", approveURL: URL(string: "https://churn.test/pair/XYZ789"))
        })
        #expect(rig.defaults.string(forKey: "serverAddress") == "https://churn.test")
        rig.model.cancelPairing()
    }

    @Test func aNewAppleTVTriesTheAddressThePersonsOtherDevicesUse() async {
        let rig = TVRig(cloudAddress: "https://icloud.test")
        rig.churn.answer("POST tv/pair/start", JSON.pairStart())
        rig.churn.answer("GET tv/pair/ABC123", ["status": "pending"])
        #expect(rig.model.address == "https://icloud.test")
        await rig.model.start()
        #expect(await eventually {
            rig.model.phase == .pairing(code: "ABC123", approveURL: URL(string: "https://icloud.test/pair/ABC123"))
        })
        rig.model.cancelPairing()
    }

    @Test func anUnreachableTypedAddressSaysWhy() async {
        let rig = TVRig()
        rig.churn.offline = true
        rig.model.address = "https://churn.test"
        rig.model.connect()
        #expect(await eventually { rig.model.message != nil })
        #expect(rig.model.message == URLError(.notConnectedToInternet).localizedDescription)
        #expect(rig.model.phase == .connect)
        #expect(rig.model.discovering == false)
        #expect(rig.defaults.string(forKey: "serverAddress") == nil)
    }

    @Test func anOldChurnSaysWhatIsMissing() async {
        let rig = TVRig()
        rig.churn.answer("GET meta", ["api": ["versions": [1], "current": 1], "features": ["device-pairing"]])
        rig.model.address = "https://churn.test"
        rig.model.connect()
        #expect(await eventually { rig.model.message != nil })
        #expect(rig.model.message?.contains("playback-client-tvos") == true)
        #expect(rig.model.phase == .connect)
        #expect(!rig.churn.requested("POST tv/pair/start"))
    }

    @Test func connectingClearsAnOldMessage() async {
        let rig = TVRig()
        rig.churn.offline = true
        rig.model.message = "Old news"
        rig.model.address = "https://churn.test"
        rig.model.connect()
        #expect(rig.model.message == nil)
        #expect(await eventually { !rig.model.discovering })
    }

    @Test func theAddressStartsAsTheSavedOne() {
        let rig = TVRig(savedAddress: "https://saved.test")
        #expect(rig.model.address == "https://saved.test")
        #expect(TVRig().model.address == "")
    }

    // MARK: Someone paired

    @Test func aSavedPairingOpensHome() async {
        let rig = await TVRig.ready()
        #expect(rig.model.phase == .ready)
        #expect(rig.model.user?.name == "Sam")
        #expect(rig.model.watching?.userId == "sam")
        #expect(rig.model.movies.map(\.name) == ["Arrival", "Paddington 2"])
        #expect(rig.model.shows.map(\.name) == ["The Bear"])
        #expect(rig.cookies.all.map(\.name) == ["churn_session"])
        #expect(rig.cookies.all.first?.value == "token-sam")
        #expect(rig.model.libraryProblem == nil)
        #expect(!rig.churn.requested("GET meta"))
    }

    @Test func severalPeopleAndNobodyChosenAsksWhoIsWatching() async {
        let rig = TVRig(signedIn: nobodyChosen())
        await rig.model.start()
        #expect(rig.model.phase == .choosing)
        #expect(rig.model.household?.people.count == 2)
        #expect(rig.churn.requests.isEmpty)
    }

    @Test func aHouseholdWithNobodyInItGoesToTheAddress() async {
        let rig = TVRig(signedIn: Household(baseURL: StubChurn.baseURL))
        rig.churn.offline = true
        await rig.model.start()
        #expect(rig.model.phase == .connect)
        #expect(rig.model.household == nil)
    }

    @Test func offlineKeepsThePairingAndOpensHome() async {
        let rig = TVRig(signedIn: household())
        rig.churn.offline = true
        await rig.model.start()
        #expect(rig.model.phase == .ready)
        #expect(rig.store.saved != nil)
        #expect(rig.model.user == nil)
        #expect(rig.model.libraryProblem == URLError(.notConnectedToInternet).localizedDescription)
    }

    @Test func aRevokedPairingUnpairsTheOnlyPerson() async {
        let rig = TVRig(signedIn: household())
        rig.churn.answer("GET auth/session", status: 401, ["error": ["code": "unauthorized", "message": "No."]])
        await rig.model.start()
        #expect(rig.model.phase == .connect)
        #expect(rig.store.saved == nil)
        #expect(rig.model.household == nil)
        #expect(rig.model.message?.contains("Sam") == true)
    }

    @Test func aRevokedPairingLeavesTheOthersToChooseFrom() async {
        let rig = TVRig(signedIn: household([("sam", "Sam"), ("alex", "Alex"), ("kim", "Kim")], current: "sam"))
        rig.churn.answer("GET auth/session", status: 401, ["error": ["code": "unauthorized", "message": "No."]])
        await rig.model.start()
        #expect(rig.model.phase == .choosing)
        #expect(rig.store.saved?.people.map(\.userId) == ["alex", "kim"])
        #expect(rig.model.message?.contains("Sam") == true)
    }

    @Test func aSessionThatIsntSignedInCountsAsRevoked() async {
        let rig = TVRig(signedIn: household())
        rig.churn.answer("GET auth/session", ["authenticated": false])
        await rig.model.start()
        #expect(rig.model.phase == .connect)
        #expect(rig.store.saved == nil)
    }

    @Test func aNewNameFromChurnIsKept() async {
        let rig = TVRig(signedIn: household())
        rig.churn.answer("GET auth/session", ["authenticated": true, "user": ["id": "sam", "name": "Samuel", "isAdmin": false]])
        await rig.model.start()
        #expect(rig.model.user?.name == "Samuel")
        #expect(rig.store.saved?.people.first?.name == "Samuel")
        #expect(rig.model.watching?.name == "Samuel")
    }

    @Test func homeAsItWasLastTimeShowsAtOnceThenChecksTheSignIn() async throws {
        let rig = TVRig(signedIn: household()) { setup in
            let item = try! decode(LibraryItem.self, ["id": "old", "name": "Cached Film", "type": "Movie"])
            try? setup.homeCache.save(HomeSnapshot(library: [item], continueWatching: []), for: "sam")
        }
        await rig.model.start()
        #expect(rig.model.phase == .ready)
        #expect(rig.model.movies.map(\.name) == ["Cached Film"])
        #expect(!rig.churn.requested("GET library"))
        #expect(rig.model.user?.name == "Sam")
        #expect(rig.cookies.all.map(\.name) == ["churn_session"])
    }

    @Test func homeFromLastTimeStillOpensWhenTheSessionCheckFails() async throws {
        let rig = TVRig(signedIn: household()) { setup in
            let item = try! decode(LibraryItem.self, ["id": "old", "name": "Cached Film", "type": "Movie"])
            try? setup.homeCache.save(HomeSnapshot(library: [item], continueWatching: []), for: "sam")
        }
        rig.churn.offline = true
        await rig.model.start()
        #expect(rig.model.phase == .ready)
        #expect(rig.model.user == nil)
        #expect(rig.store.saved != nil)
    }

    // MARK: Demo

    @Test func theDemoForgetsAnyPairingAndPairsWithTheDemoChurnOnce() async {
        let rig = TVRig(signedIn: household(), demo: true) { setup in
            try? setup.homeCache.save(HomeSnapshot(library: [], continueWatching: []), for: "sam")
        }
        rig.churn.answer("POST tv/pair/start", JSON.pairStart(code: "DEMO42"))
        rig.churn.answer("GET tv/pair/DEMO42", ["status": "pending"])
        await rig.model.start()
        #expect(rig.store.deletes == 1)
        #expect(rig.store.saved == nil)
        #expect(rig.homeCache.load(for: "sam") == nil)
        #expect(await eventually {
            rig.model.phase == .pairing(code: "DEMO42", approveURL: URL(string: "https://churn.demo.invalid/pair/DEMO42"))
        })
        await rig.model.start()
        #expect(rig.store.deletes == 1)
        rig.model.cancelPairing()
    }
}
