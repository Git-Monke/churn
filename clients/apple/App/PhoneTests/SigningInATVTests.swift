import ChurnAPI
import Foundation
import Testing
@testable import Churn

/// A TV showing its code: the signed-in iPhone or Mac offers to sign it in.
@MainActor
@Suite struct SigningInATVTests {
    static var livingRoom: [String: Any] {
        ["code": "ABC123", "deviceName": "Living Room TV", "expiresAt": "2099-01-01T00:00:00Z"]
    }

    func waiting(_ rig: PhoneRig, _ devices: [[String: Any]] = [livingRoom]) {
        rig.churn.answer("GET tv/pairings/waiting", ["pairings": devices])
    }

    @Test func aWaitingTVIsOffered() async {
        let rig = await PhoneRig.ready()
        waiting(rig)
        await rig.model.checkWaitingDevices()
        #expect(rig.model.waitingDevice?.deviceName == "Living Room TV")
        #expect(rig.model.waitingDevice?.code == "ABC123")
    }

    @Test func allowingAsksForFaceIDThenSignsItIn() async throws {
        let rig = await PhoneRig.ready()
        waiting(rig)
        rig.churn.answer("POST tv/pair/ABC123/approve", ["status": "approved", "device": [:] as [String: Any]])
        await rig.model.checkWaitingDevices()
        let device = try #require(rig.model.waitingDevice)
        await rig.model.allow(device).value
        #expect(rig.owner.reasons == ["Sign in Living Room TV to Churn"])
        #expect(rig.churn.requested("POST tv/pair/ABC123/approve"))
        #expect(rig.model.waitingDevice == nil)
        #expect(rig.model.deviceProblem == nil)
    }

    @Test func withoutFaceIDNothingIsSignedInAndItIsOfferedAgain() async throws {
        let rig = await PhoneRig.ready()
        rig.owner.passes = false
        waiting(rig)
        await rig.model.checkWaitingDevices()
        let allowing = rig.model.allow(try #require(rig.model.waitingDevice))
        // The prompt goes at once, and isn't brought back while Face ID is up.
        #expect(rig.model.waitingDevice == nil)
        await rig.model.checkWaitingDevices()
        #expect(rig.model.waitingDevice == nil)
        await allowing.value
        #expect(!rig.churn.requested("POST tv/pair/ABC123/approve"))
        // Cancelled or failed: the TV is still waiting, so it is offered again.
        await rig.model.checkWaitingDevices()
        #expect(rig.model.waitingDevice?.code == "ABC123")
    }

    @Test func notNowIsNotAskedAgainButANewCodeIs() async throws {
        let rig = await PhoneRig.ready()
        waiting(rig)
        await rig.model.checkWaitingDevices()
        rig.model.putOff(try #require(rig.model.waitingDevice))
        await rig.model.checkWaitingDevices()
        #expect(rig.model.waitingDevice == nil)
        var startedOver = Self.livingRoom
        startedOver["code"] = "XYZ789"
        waiting(rig, [Self.livingRoom, startedOver])
        await rig.model.checkWaitingDevices()
        #expect(rig.model.waitingDevice?.code == "XYZ789")
    }

    @Test func dontAllowTellsChurn() async throws {
        let rig = await PhoneRig.ready()
        waiting(rig)
        rig.churn.answer("POST tv/pair/ABC123/deny", status: 204, [:] as [String: Any])
        await rig.model.checkWaitingDevices()
        await rig.model.deny(try #require(rig.model.waitingDevice)).value
        #expect(rig.churn.requested("POST tv/pair/ABC123/deny"))
        #expect(rig.model.waitingDevice == nil)
        #expect(rig.owner.reasons.isEmpty)
    }

    @Test func answeredElsewhereSaysSo() async throws {
        let rig = await PhoneRig.ready()
        waiting(rig)
        rig.churn.answer("POST tv/pair/ABC123/approve", status: 409,
                         ["error": ["code": "pairing_already_decided", "message": "done"]])
        await rig.model.checkWaitingDevices()
        await rig.model.allow(try #require(rig.model.waitingDevice)).value
        #expect(rig.model.deviceProblem == "Living Room TV was already answered, here or on another device.")
    }

    @Test func anOlderChurnOffersNothing() async {
        let rig = await PhoneRig.ready()
        await rig.model.checkWaitingDevices()
        #expect(rig.model.waitingDevice == nil)
        #expect(rig.churn.requested("GET tv/pairings/waiting"))
    }

    @Test func signedOutNothingIsAsked() async {
        let rig = PhoneRig()
        waiting(rig)
        await rig.model.checkWaitingDevices()
        #expect(rig.model.waitingDevice == nil)
        #expect(rig.churn.requests.isEmpty)
    }

    @Test func comingBackChecksForAWaitingTV() async {
        let rig = await PhoneRig.ready()
        waiting(rig)
        await rig.model.becameActive()
        #expect(rig.model.waitingDevice?.code == "ABC123")
    }

    @Test func signingOutForgetsTheWaitingTV() async {
        let rig = await PhoneRig.ready()
        waiting(rig)
        await rig.model.checkWaitingDevices()
        rig.model.signOut()
        #expect(rig.model.waitingDevice == nil)
    }
}
