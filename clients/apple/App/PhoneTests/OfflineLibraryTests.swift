import ChurnAPI
import ChurnPlayback
import Foundation
import Testing
@testable import Churn

/// The iPhone's downloads, with a folder of the test's own and no background
/// sessions: the session events are called directly, as the system would.
@MainActor
@Suite struct OfflineLibraryTests {
    let churn = StubChurn()
    let folder = freshFolder()
    let library: OfflineLibrary
    let client: ChurnClient

    init() {
        library = OfflineLibrary(directory: folder, sessions: nil, artwork: churn)
        client = ChurnClient(baseURL: StubChurn.baseURL, token: "t", transport: churn)
    }

    /// Arrival, asked for and saved on the shelf as downloading.
    private func started(_ id: String = "j1", subtitles: [[String: Any]] = []) async {
        var answer = Fixture.playback(id)
        var item = answer["item"] as! [String: Any]
        item["subtitles"] = subtitles
        answer["item"] = item
        churn.answer("GET playback/items/\(id)", answer)
        await library.download(id, seriesId: nil, client: client)
    }

    private func file(named name: String, bytes: Int = 1_000) -> URL {
        let url = folder.appending(path: "incoming-\(name)")
        try? Data(repeating: 7, count: bytes).write(to: url)
        return url
    }

    @Test func aDownloadIsListedAsItStarts() async {
        await started()
        #expect(library.title("j1")?.name == "Arrival")
        #expect(library.title("j1")?.state == .downloading(progress: 0))
        #expect(library.downloadingCount == 1)
        #expect(library.problem("j1") == nil)
        #expect(library.playableURL("j1") == nil)
    }

    @Test func churnRefusingTheStreamIsAProblemOnTheButton() async {
        churn.answer("GET playback/items/j1", status: 500, ["error": ["code": "boom", "message": "No stream."]])
        await library.download("j1", seriesId: nil, client: client)
        #expect(library.title("j1") == nil)
        #expect(library.problem("j1") != nil)
    }

    @Test func tryingAgainClearsTheProblem() async {
        churn.answer("GET playback/items/j1", status: 500, ["error": ["code": "boom", "message": "No stream."]])
        await library.download("j1", seriesId: nil, client: client)
        await started()
        #expect(library.problem("j1") == nil)
    }

    @Test func thePosterAndCaptionsAreSavedWithIt() async {
        churn.answer("GET library/images/j1", "poster")
        churn.answer("GET playback/items/j1/subtitles/2", "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n")
        await started(subtitles: [["index": 2, "title": "English", "language": "eng", "url": "/api/v1/playback/items/j1/subtitles/2"]])
        #expect(library.artwork("j1") != nil)
        #expect(library.captions("j1")?.contains("Hello") == true)
    }

    @Test func captionsThatFailedToDownloadAreFetchedLaterAndSaved() async {
        let subtitles = [["index": 2, "title": "English", "language": "eng", "url": "/api/v1/playback/items/j1/subtitles/2"]]
        // Subtitle route not stubbed yet: the download's own caption fetch fails.
        await started(subtitles: subtitles)
        #expect(library.captions("j1") == nil)

        churn.answer("GET playback/items/j1/subtitles/2", "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n")
        let fetched = await library.loadCaptions("j1", client: client)
        #expect(fetched?.contains("Hi") == true)
        #expect(library.captions("j1")?.contains("Hi") == true)

        // Saved to disk: later plays use it without the network or another fetch.
        churn.offline = true
        let before = churn.requests.count
        let offline = await library.loadCaptions("j1", client: client)
        #expect(offline == fetched)
        #expect(churn.requests.count == before)
    }

    @Test func savedCaptionsAreNotFetchedAgainAndOfflineWithoutThemIsNil() async {
        churn.answer("GET playback/items/j1/subtitles/2", "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nSaved\n")
        await started(subtitles: [["index": 2, "title": "English", "language": "eng", "url": "/api/v1/playback/items/j1/subtitles/2"]])
        let saved = await library.loadCaptions("j1", client: client)
        #expect(saved?.contains("Saved") == true)
        #expect(churn.requests.filter { $0 == "GET playback/items/j1/subtitles/2" }.count == 1)

        #expect(await library.loadCaptions("j2", client: nil) == nil)
    }

    @Test func progressIsKeptInWholePercents() async {
        await started()
        library.progressed("j1", 0.123)
        #expect(library.title("j1")?.state == .downloading(progress: 0.12))
        library.progressed("j1", 1.7)
        #expect(library.title("j1")?.state == .downloading(progress: 1))
        library.progressed("j1", -1)
        #expect(library.title("j1")?.state == .downloading(progress: 0))
    }

    @Test func progressAfterAFailureIsIgnored() async {
        await started()
        library.finished("j1", error: URLError(.networkConnectionLost))
        library.progressed("j1", 0.5)
        guard case .failed = library.title("j1")?.state else {
            Issue.record("expected the download to stay failed")
            return
        }
    }

    @Test func aFinishedFileIsMovedAndReady() async throws {
        await started()
        let response = HTTPURLResponse(url: URL(string: "https://churn.test/stream/j1.mp4")!, statusCode: 200,
                                       httpVersion: nil, headerFields: ["Content-Disposition": "attachment; filename=\"Arrival.mkv\""])
        library.fileArrived("j1", at: file(named: "a"), response: response)
        library.finished("j1", error: nil)
        let title = try #require(library.title("j1"))
        #expect(title.state == .ready)
        #expect(title.bytes ?? 0 > 0)
        let url = try #require(library.playableURL("j1"))
        #expect(url.lastPathComponent == "j1.mkv")
        #expect(url.path.hasPrefix(folder.path) || url.resolvingSymlinksInPath().path.hasPrefix(folder.resolvingSymlinksInPath().path))
        #expect(library.downloadingCount == 0)
    }

    @Test func aFileWithoutANameIsAnMP4() async throws {
        await started()
        library.fileArrived("j1", at: file(named: "b"), response: nil)
        library.finished("j1", error: nil)
        #expect(try #require(library.playableURL("j1")).pathExtension == "mp4")
    }

    @Test func anErrorAnswerFailsTheDownload() async {
        await started()
        let response = HTTPURLResponse(url: URL(string: "https://churn.test/x")!, statusCode: 403, httpVersion: nil, headerFields: nil)
        library.fileArrived("j1", at: file(named: "c"), response: response)
        library.finished("j1", error: nil)
        #expect(library.title("j1")?.state == .failed("Churn answered 403."))
        #expect(library.problem("j1") == "Churn answered 403.")
    }

    @Test func finishingWithNoFileFails() async {
        await started()
        library.finished("j1", error: nil)
        #expect(library.title("j1")?.state == .failed("The download didn't save."))
    }

    @Test func aCancelledDownloadRecordsNothing() async {
        await started()
        library.finished("j1", error: URLError(.cancelled))
        #expect(library.title("j1")?.state == .downloading(progress: 0))
    }

    @Test func anHLSDownloadIsSavedWhereItWasPut() async throws {
        await started()
        let saved = folder.appending(path: "hls.movpkg", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: saved, withIntermediateDirectories: true)
        try Data(repeating: 1, count: 2_000).write(to: saved.appending(path: "segment"))
        library.willSave("j1", at: saved)
        library.finished("j1", error: nil)
        #expect(library.title("j1")?.state == .ready)
        #expect(library.title("j1")?.bytes ?? 0 > 0)
        #expect(library.playableURL("j1") != nil)
    }

    @Test func eventsForAnUnknownTitleAreIgnored() {
        library.progressed("nope", 0.5)
        library.finished("nope", error: nil)
        library.fileArrived("nope", at: file(named: "d"), response: nil)
        #expect(library.shelf.titles.isEmpty)
    }

    @Test func removingDeletesTheFileAndWhatCameWithIt() async throws {
        churn.answer("GET library/images/j1", "poster")
        await started()
        library.fileArrived("j1", at: file(named: "e"), response: nil)
        library.finished("j1", error: nil)
        let url = try #require(library.playableURL("j1"))
        await library.remove("j1")
        #expect(library.title("j1") == nil)
        #expect(!FileManager.default.fileExists(atPath: url.path))
        #expect(library.artwork("j1") == nil)
    }

    @Test func removeAllEmptiesTheShelf() async {
        await started("j1")
        await started("j2")
        await library.removeAll()
        #expect(library.shelf.titles.isEmpty)
    }

    @Test func playedPositionsAreKeptUntilSent() async {
        await started()
        library.played("j1", positionTicks: 500, sent: false)
        #expect(library.shelf.unsent.map(\.id) == ["j1"])
        #expect(library.title("j1")?.positionTicks == 500)
        library.played("j1", positionTicks: 600, sent: true)
        #expect(library.shelf.unsent.isEmpty)
    }

    @Test func theShelfIsKeptInItsFolder() async {
        await started()
        let reopened = OfflineLibrary(directory: folder, sessions: nil, artwork: churn)
        #expect(reopened.title("j1")?.name == "Arrival")
    }

    @Test func concurrentDownloadCallsOnlyStartOneDownload() async {
        churn.answer("GET playback/items/j1", Fixture.playback("j1"))
        let slow = SlowTransport(wrapping: churn, delayMs: 120)
        let slowClient = ChurnClient(baseURL: StubChurn.baseURL, token: "t", transport: slow)

        async let first: Void = library.download("j1", seriesId: nil, client: slowClient)
        async let second: Void = library.download("j1", seriesId: nil, client: slowClient)
        async let third: Void = library.download("j1", seriesId: nil, client: slowClient)
        _ = await (first, second, third)

        #expect(churn.requests.filter { $0 == "GET playback/items/j1" }.count == 1)
        #expect(library.title("j1")?.state == .downloading(progress: 0))
    }

    @Test func askingAgainWhileDownloadingDoesNotRestartProgress() async {
        await started()
        library.progressed("j1", 0.42)
        let callsBefore = churn.requests.filter { $0 == "GET playback/items/j1" }.count
        await library.download("j1", seriesId: nil, client: client)
        #expect(churn.requests.filter { $0 == "GET playback/items/j1" }.count == callsBefore)
        #expect(library.title("j1")?.state == .downloading(progress: 0.42))
    }

    @Test func aSavedDownloadIsNotRedownloadedOrOverwrittenByErrors() async {
        await started()
        library.fileArrived("j1", at: file(named: "movie.mp4"), response: nil)
        library.finished("j1", error: nil)
        guard case .ready = library.title("j1")?.state else {
            Issue.record("Expected a saved download")
            return
        }
        let callsBefore = churn.requests.filter { $0 == "GET playback/items/j1" }.count

        await library.download("j1", seriesId: nil, client: client)
        library.finished("j1", error: URLError(.networkConnectionLost))

        #expect(churn.requests.filter { $0 == "GET playback/items/j1" }.count == callsBefore)
        #expect(library.title("j1")?.state == .ready)
        #expect(library.playableURL("j1") != nil)
    }

    @Test func aDownloadThatCompletesAfterAnEarlierErrorStillBecomesReady() async throws {
        await started()
        let errorResponse = HTTPURLResponse(url: StubChurn.baseURL, statusCode: 500, httpVersion: nil, headerFields: nil)!
        library.fileArrived("j1", at: file(named: "failed.mp4"), response: errorResponse)
        guard case .failed = library.title("j1")?.state else {
            Issue.record("Expected a failed state before the healthy task arrives")
            return
        }

        // The other, healthy task for this item then finishes and puts its file in place.
        let incoming = folder.appending(path: "late.movpkg")
        try FileManager.default.createDirectory(at: incoming, withIntermediateDirectories: true)
        try Data(repeating: 1, count: 4096).write(to: incoming.appending(path: "part"))
        library.willSave("j1", at: incoming)
        library.finished("j1", error: nil)

        #expect(library.title("j1")?.state == .ready)
        #expect(library.playableURL("j1") != nil)
    }

    @Test func finishingWithAMissingFileKeepsAnExistingFailureReason() async {
        await started()
        library.willSave("j1", at: folder.appending(path: "missing.movpkg"))
        let errorResponse = HTTPURLResponse(url: StubChurn.baseURL, statusCode: 500, httpVersion: nil, headerFields: nil)!
        library.fileArrived("j1", at: file(named: "err.mp4"), response: errorResponse)
        library.finished("j1", error: nil)
        #expect(library.title("j1")?.state == .failed("Churn answered 500."))
        #expect(library.playableURL("j1") == nil)
    }

    @Test func removingWhileTheStreamIsLoadingDoesNotAddTheTitleBack() async {
        churn.answer("GET playback/items/j1", Fixture.playback("j1"))
        let slow = SlowTransport(wrapping: churn, delayMs: 120)
        let slowClient = ChurnClient(baseURL: StubChurn.baseURL, token: "t", transport: slow)

        async let loading: Void = library.download("j1", seriesId: nil, client: slowClient)
        try? await Task.sleep(for: .milliseconds(30))
        await library.remove("j1")
        _ = await loading

        #expect(library.title("j1") == nil)
        #expect(library.problem("j1") == nil)
    }

    @Test func backgroundSessionCompletionHandlersRunOnceOnFinishEvents() {
        let identifier = "test.bg.\(UUID().uuidString)"
        let calls = Counter()
        BackgroundSessionEvents.store({ calls.increment() }, for: identifier)
        #expect(calls.value == 0)

        BackgroundSessionEvents.finished(identifier)
        BackgroundSessionEvents.finished(identifier)
        #expect(calls.value == 1)

        // A different session's handler is untouched.
        let otherId = "test.bg.\(UUID().uuidString)"
        let other = Counter()
        BackgroundSessionEvents.store({ other.increment() }, for: otherId)
        BackgroundSessionEvents.finished(identifier)
        #expect(other.value == 0)
        BackgroundSessionEvents.finished(otherId)
        #expect(other.value == 1)
    }

    @Test(arguments: [
        ("/.nofollow\(URL.homeDirectory.path)/Library/x.movpkg", "Library/x.movpkg"),
        ("\(URL.homeDirectory.path)/Documents/a.mp4", "Documents/a.mp4"),
        ("/elsewhere/a.mp4", "/elsewhere/a.mp4"),
    ])
    func pathsAreKeptRelativeToHome(_ path: String, _ expected: String) {
        #expect(OfflineLibrary.homeRelative(URL(filePath: path)) == expected)
    }
}

/// Counts callbacks from concurrent contexts safely.
private final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    var value: Int { lock.lock(); defer { lock.unlock() }; return count }
    func increment() { lock.lock(); count += 1; lock.unlock() }
}

/// Holds each request briefly so overlapping `download` calls can be tested.
private struct SlowTransport: HTTPTransport {
    let base: StubChurn
    let delayMs: UInt64
    init(wrapping base: StubChurn, delayMs: UInt64) {
        self.base = base
        self.delayMs = delayMs
    }
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        try? await Task.sleep(for: .milliseconds(delayMs))
        return try await base.send(request)
    }
}

#if os(iOS)  // The Live Activity is iPhone and iPad only.
@MainActor
@Suite struct LiveActivityTests {
    typealias Item = OnItsWaySummary.Item
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func summary(_ items: [Item], more: Int = 0) -> OnItsWaySummary { OnItsWaySummary(items: items, more: more) }

    @Test func theSameTitlesAtTheSameStagesNeedNoUpdate() {
        let a = summary([Item(key: "a", title: "A", stage: .downloading, progress: 0.50, finishes: now, started: now)])
        let b = summary([Item(key: "a", title: "A", stage: .downloading, progress: 0.53, finishes: now.addingTimeInterval(30), started: now)])
        #expect(OnItsWayActivity.close(a, b))
    }

    @Test func aNewStageNeedsAnUpdate() {
        let a = summary([Item(key: "a", title: "A", stage: .downloading)])
        let b = summary([Item(key: "a", title: "A", stage: .importing)])
        #expect(!OnItsWayActivity.close(a, b))
    }

    @Test func progressMovingFivePercentNeedsAnUpdate() {
        let a = summary([Item(key: "a", title: "A", stage: .downloading, progress: 0.50)])
        let b = summary([Item(key: "a", title: "A", stage: .downloading, progress: 0.56)])
        #expect(!OnItsWayActivity.close(a, b))
    }

    @Test func anEstimateMovingAMinuteNeedsAnUpdate() {
        let a = summary([Item(key: "a", title: "A", stage: .downloading, finishes: now)])
        let b = summary([Item(key: "a", title: "A", stage: .downloading, finishes: now.addingTimeInterval(90))])
        #expect(!OnItsWayActivity.close(a, b))
    }

    @Test func otherTitlesOrMoreOfThemNeedAnUpdate() {
        let a = summary([Item(key: "a", title: "A", stage: .finding)])
        #expect(!OnItsWayActivity.close(a, summary([Item(key: "b", title: "B", stage: .finding)])))
        #expect(!OnItsWayActivity.close(a, summary([Item(key: "a", title: "A", stage: .finding)], more: 1)))
        #expect(!OnItsWayActivity.close(a, summary([Item(key: "a", title: "A", stage: .finding),
                                                    Item(key: "b", title: "B", stage: .finding)])))
    }

    @Test func datesAreNearWithinAMinute() {
        #expect(OnItsWayActivity.near(nil, nil))
        #expect(OnItsWayActivity.near(now, now.addingTimeInterval(59)))
        #expect(!OnItsWayActivity.near(now, now.addingTimeInterval(61)))
        #expect(!OnItsWayActivity.near(now, nil))
        #expect(!OnItsWayActivity.near(nil, now))
    }

    @Test func debugBuildsUseDevelopmentPushTokens() {
        #if DEBUG
        #expect(LiveActivityRegistration.Environment.thisBuild == .development)
        #else
        #expect(LiveActivityRegistration.Environment.thisBuild == .production)
        #endif
    }
}
#endif

@Suite struct DownloadTimeLeftTests {
    @Test(arguments: [(30, "1 min left"), (600, "10 min left"), (3_900, "1 hr, 5 min left")])
    func timeLeftReadsNaturally(_ seconds: Int, _ expected: String) {
        #expect(Arrival.Status.left(seconds) == expected)
    }
}
