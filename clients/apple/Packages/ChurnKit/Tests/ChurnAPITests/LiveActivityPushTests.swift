import Foundation
import Testing
@testable import ChurnAPI

@Suite struct LiveActivityPush {
    private let registration = LiveActivityRegistration(
        token: Data([0x0a, 0xff, 0x00, 0x7b]), environment: .production, bundleId: "com.example.churn")

    @Test func theTokenIsLowercaseHex() {
        #expect(registration.token == "0aff007b")
    }

    @Test func registeringPostsTheTokenToChurn() async throws {
        let fake = FakeTransport([.init(status: 204, body: "")])
        let supported = try await ChurnClient(baseURL: base, token: "t", transport: fake)
            .registerLiveActivity(registration)
        #expect(supported)
        let request = try #require(fake.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "https://churn.example.net/api/v1/live-activity")
        let body = try JSONDecoder().decode(LiveActivityRegistration.self, from: try #require(request.httpBody))
        #expect(body == registration)
    }

    @Test(arguments: [404, 501])
    func aChurnWithoutPushesSaysSoQuietly(status: Int) async throws {
        let fake = FakeTransport([.init(status: status, body: "")])
        let supported = try await ChurnClient(baseURL: base, token: "t", transport: fake)
            .registerLiveActivity(registration)
        #expect(!supported)
    }

    @Test func otherFailuresAreErrors() async {
        let fake = FakeTransport([.init(status: 500, body: #"{"error":{"code":"x","message":"broken"}}"#)])
        await #expect(throws: ChurnError.self) {
            try await ChurnClient(baseURL: base, token: "t", transport: fake).registerLiveActivity(registration)
        }
    }

    @Test func unregisteringDeletes() async throws {
        let fake = FakeTransport([.init(status: 204, body: "")])
        try await ChurnClient(baseURL: base, token: "t", transport: fake).unregisterLiveActivity()
        #expect(fake.requests.first?.httpMethod == "DELETE")
    }

    /// The contract with Churn's pushes: the content-state Churn sends must
    /// decode the way ActivityKit decodes it, with a plain JSONDecoder, so
    /// dates are seconds since 2001-01-01.
    @Test func aPushedContentStateDecodesAsActivityKitDecodesIt() throws {
        let json = #"""
        {"items":[{"key":"movie:1","title":"Arrival","stage":"downloading","progress":0.5,
                   "finishes":786240000,"started":786236400},
                  {"key":"series:2","title":"The Bear","stage":"waiting"}],
         "more":1}
        """#
        let state = try JSONDecoder().decode(OnItsWaySummary.self, from: Data(json.utf8))
        #expect(state.more == 1)
        #expect(state.items.map(\.stage) == [.downloading, .waiting])
        #expect(state.lead?.finishes == Date(timeIntervalSinceReferenceDate: 786_240_000))
        #expect(state.items[1].progress == nil)
    }

    @Test func signInAlertsPostTheAppsToken() async throws {
        let fake = FakeTransport([.init(status: 204, body: "")])
        let supported = try await ChurnClient(baseURL: base, token: "t", transport: fake)
            .registerSignInAlerts(registration)
        #expect(supported)
        let request = try #require(fake.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "https://churn.example.net/api/v1/sign-in-alerts")
        let body = try JSONDecoder().decode(PushRegistration.self, from: try #require(request.httpBody))
        #expect(body == registration)
    }

    @Test(arguments: [404, 501])
    func aChurnWithoutSignInAlertsSaysSoQuietly(status: Int) async throws {
        let fake = FakeTransport([.init(status: status, body: "")])
        let supported = try await ChurnClient(baseURL: base, token: "t", transport: fake)
            .registerSignInAlerts(registration)
        #expect(!supported)
    }

    @Test func stoppingSignInAlertsDeletes() async throws {
        let fake = FakeTransport([.init(status: 204, body: "")])
        try await ChurnClient(baseURL: base, token: "t", transport: fake).unregisterSignInAlerts()
        #expect(fake.requests.first?.httpMethod == "DELETE")
        #expect(fake.requests.first?.url?.path == "/api/v1/sign-in-alerts")
    }
}
