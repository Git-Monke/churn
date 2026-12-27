import Foundation
import Synchronization
import Testing
@testable import ChurnAPI

/// Answers each request from a list of canned responses, in order, and keeps
/// the requests it saw. Every test makes its own.
final class FakeTransport: HTTPTransport {
    struct Canned { let status: Int; let body: String }
    private let state: Mutex<(answers: [Canned], seen: [URLRequest])>

    init(_ answers: [Canned]) { state = Mutex((answers, [])) }

    var requests: [URLRequest] { state.withLock { $0.seen } }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let answer = state.withLock { s -> Canned? in
            s.seen.append(request)
            return s.answers.isEmpty ? nil : s.answers.removeFirst()
        }
        guard let answer else { throw URLError(.cannotConnectToHost) }
        let response = HTTPURLResponse(url: request.url!, statusCode: answer.status, httpVersion: nil, headerFields: nil)!
        return (Data(answer.body.utf8), response)
    }
}

func ok(_ body: String) -> FakeTransport.Canned { .init(status: 200, body: body) }
let base = URL(string: "https://churn.example.net")!

@Suite struct AddressParsing {
    @Test(arguments: [
        ("churn.example.net", "https://churn.example.net"),
        ("  http://192.168.1.5:4000/  ", "http://192.168.1.5:4000"),
        ("HTTPS://Churn.example.net/some/page?x=1", "https://Churn.example.net"),
    ])
    func accepts(_ text: String, _ expected: String) {
        #expect(ChurnClient.parseAddress(text)?.absoluteString == expected)
    }

    @Test(arguments: ["", "   ", "ftp://churn.example.net", "not an address", "https://"])
    func refuses(_ text: String) {
        #expect(ChurnClient.parseAddress(text) == nil)
    }
}

@Suite struct Requests {
    @Test func versionedPathAndBearerToken() async throws {
        let fake = FakeTransport([ok(#"{"state":"ok","items":[],"total":0,"source":"jellyfin"}"#)])
        let client = ChurnClient(baseURL: base, token: "device-token", transport: fake)
        _ = try await client.library()
        let request = try #require(fake.requests.first)
        #expect(request.url?.absoluteString == "https://churn.example.net/api/v1/library")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer device-token")
    }

    @Test func noTokenNoHeader() async throws {
        let fake = FakeTransport([ok(#"{"api":{"versions":[1],"current":1},"features":[]}"#)])
        _ = try await ChurnClient(baseURL: base, transport: fake).meta()
        #expect(fake.requests.first?.value(forHTTPHeaderField: "Authorization") == nil)
    }

    @Test func playbackAsksForAppleTVFormats() async throws {
        let item = #"""
        {"state":"ok","item":{"id":"e1","name":"Pilot","type":"Episode","streamUrl":"/api/playback/items/e1/hls.m3u8",
         "playbackMethod":"hls","directPlay":false,"quality":"max","client":"tvos","qualities":[],"subtitles":[],
         "positionTicks":1985089530,"segments":{"intro":{"startSec":1,"endSec":29.3}}}}
        """#
        let fake = FakeTransport([ok(item)])
        let result = try await ChurnClient(baseURL: base, token: "t", transport: fake).playback(itemId: "e1")
        let query = URLComponents(url: try #require(fake.requests.first?.url), resolvingAgainstBaseURL: false)?.queryItems
        #expect(query?.contains(URLQueryItem(name: "client", value: "tvos")) == true)
        #expect(result.playbackMethod == .hls)
        #expect(result.segments?.intro == SegmentRange(startSec: 1, endSec: 29.3))
    }

    @Test(arguments: [(500, "500"), (2000, "2000"), (2560, "2000"), (0, "1")])
    func imageWidthStaysWithinWhatChurnServes(asked: Int, sent: String) throws {
        let url = ChurnClient(baseURL: base).imageURL(itemId: "m1", kind: .backdrop, maxWidth: asked)
        let query = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        #expect(query.first { $0.name == "maxWidth" }?.value == sent)
        #expect(query.first { $0.name == "type" }?.value == "Backdrop")
    }

    @Test func playbackWithoutAnItemIsAnError() async {
        let fake = FakeTransport([ok(#"{"state":"unreachable","detail":"Jellyfin is down"}"#)])
        await #expect(throws: ChurnError.http(status: 200, code: "unreachable", message: "Jellyfin is down")) {
            try await ChurnClient(baseURL: base, token: "t", transport: fake).playback(itemId: "x")
        }
    }

    @Test func reportPostsJSON() async throws {
        let fake = FakeTransport([.init(status: 204, body: "")])
        let report = PlaybackReport(positionTicks: 10, playSessionId: "s", mediaSourceId: "m", isPaused: false, playbackMethod: "hls")
        try await ChurnClient(baseURL: base, token: "t", transport: fake).report(itemId: "e1", .start, report)
        let request = try #require(fake.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path == "/api/v1/playback/items/e1/start")
        let body = try JSONSerialization.jsonObject(with: try #require(request.httpBody)) as? [String: Any]
        #expect(body?["positionTicks"] as? Int == 10)
    }

    @Test func serverErrorsCarryChurnsMessage() async {
        let fake = FakeTransport([.init(status: 401, body: #"{"error":{"code":"unauthorized","message":"Sign in again"}}"#)])
        do {
            _ = try await ChurnClient(baseURL: base, token: "t", transport: fake).session()
            Issue.record("expected an error")
        } catch let error as ChurnError {
            #expect(error == .http(status: 401, code: "unauthorized", message: "Sign in again"))
            #expect(error.isUnauthorized)
        } catch {
            Issue.record("unexpected \(error)")
        }
    }

    @Test func serverURLsAreResolvedAndExtended() {
        let client = ChurnClient(baseURL: base)
        let url = client.resolve("/api/library/images/abc?tag=t1&maxWidth=100",
                                 adding: [URLQueryItem(name: "maxWidth", value: "520")])
        #expect(url?.absoluteString == "https://churn.example.net/api/library/images/abc?tag=t1&maxWidth=520")
    }

    @Test func sessionCookieIsSecureOnHTTPS() throws {
        let cookie = try #require(ChurnClient(baseURL: base, token: "tok").sessionCookie)
        #expect(cookie.name == "churn_session" && cookie.value == "tok" && cookie.isSecure)
        #expect(ChurnClient(baseURL: base).sessionCookie == nil)
    }
}

@Suite struct CompatibilityCheck {
    func meta(_ versions: [Int], _ features: [String]) throws -> Meta {
        let json: [String: Any] = ["api": ["versions": versions, "current": versions.last ?? 0], "features": features]
        return try JSONDecoder().decode(Meta.self, from: JSONSerialization.data(withJSONObject: json))
    }

    @Test func acceptsAServerWithEverything() throws {
        try Compatibility.check(try meta([1], ["device-pairing", "playback-client-tvos", "stats"]))
    }

    @Test func refusesAnotherVersion() throws {
        let other = try meta([2], Compatibility.requiredFeatures)
        #expect(throws: ChurnError.self) { try Compatibility.check(other) }
    }

    @Test func namesTheMissingFeature() throws {
        let partial = try meta([1], ["device-pairing"])
        #expect(throws: ChurnError.incompatible("This Churn is missing playback-client-tvos. Update Churn and try again.")) {
            try Compatibility.check(partial)
        }
    }
}

@Suite struct Pairing {
    let start = PairingStart(code: "ABCD", pollToken: "poll", approvePath: "/#/pair/ABCD",
                             pollIntervalSeconds: 2, expiresAt: "2026-12-05T00:00:00Z")
    let noWait: @Sendable (Duration) async throws -> Void = { _ in }

    @Test func pollsUntilApproved() async throws {
        let fake = FakeTransport([ok(#"{"status":"pending"}"#), ok(#"{"status":"pending"}"#),
                                  ok(#"{"status":"approved","token":"dev","user":{"id":"u","name":"Micah","isAdmin":true}}"#)])
        let result = try await ChurnClient(baseURL: base, transport: fake).waitForApproval(start, sleep: noWait)
        #expect(result.token == "dev" && result.user?.name == "Micah")
        #expect(fake.requests.count == 3)
        #expect(fake.requests.allSatisfy { $0.value(forHTTPHeaderField: "x-churn-pair-token") == "poll" })
    }

    @Test func refused() async {
        let fake = FakeTransport([ok(#"{"status":"denied"}"#)])
        await #expect(throws: ChurnError.pairingDenied) {
            try await ChurnClient(baseURL: base, transport: fake).waitForApproval(start, sleep: noWait)
        }
    }

    @Test func expiredCode() async {
        let fake = FakeTransport([.init(status: 404, body: #"{"error":{"code":"pairing_not_found","message":"expired"}}"#)])
        await #expect(throws: ChurnError.pairingExpired) {
            try await ChurnClient(baseURL: base, transport: fake).waitForApproval(start, sleep: noWait)
        }
    }

    @Test func approveURLIsAbsolute() {
        #expect(ChurnClient(baseURL: base).approveURL(start)?.absoluteString == "https://churn.example.net/#/pair/ABCD")
    }

    @Test func signsInOnTheOneStepPageWithTheTokenInTheFragment() throws {
        let json = #"{"code":"ABCD","pollToken":"p/ll+1","approvePath":"/#/pair?code=ABCD","signInPath":"/#/sign-in-device?code=ABCD","pollIntervalSeconds":3,"expiresAt":"2099-01-01T00:00:00Z"}"#
        let start = try JSONDecoder().decode(PairingStart.self, from: Data(json.utf8))
        let url = try #require(ChurnClient(baseURL: base).signInURL(start))
        #expect(url.absoluteString == "https://churn.example.net/#/sign-in-device?code=ABCD&token=p%2Fll%2B1")
        // Only the fragment carries the token; the request a browser sends has none of it.
        #expect(url.query == nil && url.path() == "/")
    }

    @Test func aSignInPathWithoutAQueryStillGetsTheToken() throws {
        let json = #"{"code":"ABCD","pollToken":"tok","approvePath":"/#/pair","signInPath":"/#/sign-in-device","pollIntervalSeconds":3,"expiresAt":"2099-01-01T00:00:00Z"}"#
        let start = try JSONDecoder().decode(PairingStart.self, from: Data(json.utf8))
        #expect(ChurnClient(baseURL: base).signInURL(start)?.absoluteString == "https://churn.example.net/#/sign-in-device?token=tok")
    }

    @Test func startingSaysWhatSortOfDeviceThisIs() async throws {
        let fake = FakeTransport([ok(#"{"code":"ABCD","pollToken":"p","approvePath":"/#/pair","pollIntervalSeconds":3,"expiresAt":"2099-01-01T00:00:00Z"}"#)])
        _ = try await ChurnClient(baseURL: base, transport: fake).startPairing(deviceName: "Churn on Sam's iPhone", kind: .phone)
        let body = try JSONSerialization.jsonObject(with: try #require(fake.requests.first?.httpBody)) as? [String: String]
        #expect(body == ["deviceName": "Churn on Sam's iPhone", "deviceKind": "phone"])
    }

    @Test func aMacCanAskThePersonsPhonesToSignItIn() async throws {
        let fake = FakeTransport([ok(#"{"code":"ABCD","pollToken":"p","approvePath":"/#/pair","pollIntervalSeconds":3,"expiresAt":"2099-01-01T00:00:00Z"}"#)])
        _ = try await ChurnClient(baseURL: base, transport: fake)
            .startPairing(deviceName: "Churn on Sam's Mac", kind: .computer, askPhones: true)
        let body = try JSONSerialization.jsonObject(with: try #require(fake.requests.first?.httpBody)) as? [String: Any]
        #expect(body?["deviceKind"] as? String == "computer")
        #expect(body?["askPhones"] as? Bool == true)
    }

    @Test func listsWaitingDevicesAndApprovesOrDeniesThem() async throws {
        let fake = FakeTransport([
            ok(#"{"pairings":[{"code":"ABC123","deviceName":"Living Room TV","expiresAt":"2099-01-01T00:00:00Z"}]}"#),
            ok(#"{"status":"approved","device":{}}"#),
            .init(status: 204, body: ""),
        ])
        let client = ChurnClient(baseURL: base, token: "phone", transport: fake)
        let waiting = try await client.waitingDevices()
        #expect(waiting == [WaitingDevice(code: "ABC123", deviceName: "Living Room TV", expiresAt: "2099-01-01T00:00:00Z")])
        try await client.approveDevice(waiting[0])
        try await client.denyDevice(waiting[0])
        #expect(fake.requests.map { "\($0.httpMethod ?? "") \($0.url?.path ?? "")" } == [
            "GET /api/v1/tv/pairings/waiting",
            "POST /api/v1/tv/pair/ABC123/approve",
            "POST /api/v1/tv/pair/ABC123/deny",
        ])
        #expect(fake.requests.allSatisfy { $0.value(forHTTPHeaderField: "Authorization") == "Bearer phone" })
    }

    @Test func anAlreadyAnsweredDeviceIsAnError() async {
        let fake = FakeTransport([.init(status: 409, body: #"{"error":{"code":"pairing_already_decided","message":"done"}}"#)])
        let device = WaitingDevice(code: "ABC123", deviceName: "TV", expiresAt: "2099-01-01T00:00:00Z")
        await #expect(throws: ChurnError.http(status: 409, code: "pairing_already_decided", message: "done")) {
            try await ChurnClient(baseURL: base, token: "t", transport: fake).approveDevice(device)
        }
    }

    @Test func anOlderChurnSignsInOnItsApprovePage() {
        #expect(ChurnClient(baseURL: base).signInURL(start)?.absoluteString == "https://churn.example.net/#/pair/ABCD")
    }
}

@Suite struct Decoding {
    @Test func continueWatchingAndShows() throws {
        let resume = #"""
        {"source":"jellyfin","state":"ok","items":[{"id":"e1","kind":"episode","title":"South Park","episodeTitle":"Pilot",
         "seasonNumber":1,"episodeNumber":1,"seriesId":"s1","positionTicks":1985089530,"runtimeTicks":13350010000,
         "playedPercentage":14.9,"imageUrl":"/api/library/images/e1?tag=x","lastPlayedDate":"2026-12-05T05:53:24Z"}]}
        """#
        let items = try JSONDecoder().decode(ContinueWatchingResponse.self, from: Data(resume.utf8)).items
        #expect(items.first?.kind == .episode && items.first?.seriesId == "s1")

        let show = #"""
        {"source":"jellyfin","state":"ok","series":{"title":"South Park","year":1997},"defaultSeason":29,
         "seasons":[{"seasonNumber":29,"name":"Season 29","episodeCount":4,"availableCount":1,"downloadingCount":0}],
         "episodes":[{"key":"29-4","seasonNumber":29,"episodeNumber":4,"title":"Guinea Pig","availability":"jellyfin",
         "jellyfinId":"e1"}]}
        """#
        let detail = try JSONDecoder().decode(ShowDetail.self, from: Data(show.utf8))
        #expect(detail.episodes.first?.availability == .jellyfin && detail.defaultSeason == 29)
    }
}
