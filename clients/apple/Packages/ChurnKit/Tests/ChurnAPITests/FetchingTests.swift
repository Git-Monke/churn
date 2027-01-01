import Foundation
import Synchronization
import Testing
@testable import ChurnAPI

private let movie = try! JSONDecoder().decode(SearchResult.self, from: Data(
    #"{"key":"movie:438631","kind":"movie","title":"Dune","year":2021,"inLibrary":false,"tmdbId":438631}"#.utf8))

private func releases(_ state: String, fetchedAt: String = "2026-12-06T12:00:00.000Z", groups: String = "[]", detail: String? = nil) -> FakeTransport.Canned {
    let detailJSON = detail.map { #","detail":"\#($0)""# } ?? ""
    return ok(#"{"state":"\#(state)","fetchedAt":"\#(fetchedAt)","groups":\#(groups)\#(detailJSON),"refreshing":false}"#)
}

private func group(_ tier: Int, _ releases: [(String, Bool)]) -> String {
    let items = releases.map { #"{"id":"\#($0.0)","title":"r \#($0.0)","canGrab":\#($0.1),"seeders":10}"# }
    return #"{"tier":\#(tier),"label":"t\#(tier)","releases":[\#(items.joined(separator: ","))]}"#
}

private let added = ok(#"{"status":"added","service":"radarr","title":"Dune","id":42,"searching":true}"#)
private let grabbed = ok(#"{"status":"grabbed","title":"Dune"}"#)
private let noon = Date(timeIntervalSince1970: 1_796_558_400) // 2026-12-06T12:00:00Z

private func fetcher(_ transport: FakeTransport, now: Date = noon) -> MovieFetcher {
    MovieFetcher(client: ChurnClient(baseURL: base, token: "t", transport: transport),
                 patience: .seconds(10), sleep: { _ in }, now: { now })
}

private func paths(_ transport: FakeTransport) -> [String] {
    transport.requests.map { "\($0.httpMethod ?? "GET") \($0.url!.path)" }
}

@Suite struct GettingAMovie {
    @Test func oneTimeMovieChoiceReachesTheRequest() async throws {
        let groups = "[\(group(3, [("uhd", true)])),\(group(2, [("hd", true)]))]"
        let transport = FakeTransport([added, releases("ready", groups: groups), grabbed])
        _ = try await fetcher(transport).fetch(movie, quality: .saveSpace)
        let body = try #require(transport.requests.last?.httpBody)
        #expect(String(decoding: body, as: UTF8.self) == #"{"releaseId":"hd"}"#)
    }

    @Test func requestsWaitsForTheSearchAndStartsTheBestRelease() async throws {
        let transport = FakeTransport([
            added,
            releases("searching"),
            releases("ready", groups: "[\(group(3, [("aaa", true)])),\(group(2, [("bbb", false), ("ccc", true)]))]"),
            grabbed,
        ])
        let steps = Mutex<[FetchStep]>([])
        let outcome = try await fetcher(transport).fetch(movie) { step in steps.withLock { $0.append(step) } }
        #expect(outcome == .started(movieId: 42))
        #expect(steps.withLock { $0 } == [.requesting, .finding, .starting])
        #expect(paths(transport) == [
            "POST /api/v1/requests",
            "GET /api/v1/library/movies/42/releases",
            "GET /api/v1/library/movies/42/releases",
            "POST /api/v1/library/movies/42/releases/grab",
        ])
        // 1080p before 4K, and the first one Churn can send.
        let body = try #require(transport.requests.last?.httpBody)
        #expect(String(decoding: body, as: UTF8.self) == #"{"releaseId":"ccc"}"#)
    }

    @Test func nothingToDownloadSaysSo() async throws {
        let transport = FakeTransport([added, releases("ready", detail: "No indexer returned a usable release.")])
        let outcome = try await fetcher(transport).fetch(movie)
        #expect(outcome == .noCopy(movieId: 42, detail: "No indexer returned a usable release."))
    }

    @Test func anOldEmptySearchIsRunAgain() async throws {
        let transport = FakeTransport([
            ok(#"{"status":"already_exists","service":"radarr","title":"Dune","id":42}"#),
            releases("ready", fetchedAt: "2026-11-01T12:00:00Z"),
            releases("searching"),
            releases("ready", groups: "[\(group(1, [("ddd", true)]))]"),
            grabbed,
        ])
        let outcome = try await fetcher(transport).fetch(movie)
        #expect(outcome == .started(movieId: 42))
        #expect(paths(transport)[2] == "POST /api/v1/library/movies/42/releases/refresh")
    }

    @Test func aRecentEmptySearchIsNotRunAgain() async throws {
        let transport = FakeTransport([added, releases("ready", fetchedAt: "2026-12-06T11:00:00Z")])
        #expect(try await fetcher(transport).fetch(movie) == .noCopy(movieId: 42, detail: nil))
        #expect(transport.requests.count == 2)
    }

    @Test func aSearchThatNeverFinishesGivesUp() async throws {
        let transport = FakeTransport([added] + Array(repeating: releases("searching"), count: 6))
        #expect(try await fetcher(transport).fetch(movie) == .noCopy(movieId: 42, detail: nil))
        #expect(transport.requests.count == 7) // the request, then 1 + 10 s / 2 s polls
    }

    @Test func aRefusedGrabIsAnError() async {
        let transport = FakeTransport([
            added,
            releases("ready", groups: "[\(group(2, [("eee", true)]))]"),
            .init(status: 507, body: #"{"error":{"code":"disk_share_full","message":"Your share of the disk is full."}}"#),
        ])
        await #expect(throws: ChurnError.http(status: 507, code: "disk_share_full", message: "Your share of the disk is full.")) {
            try await fetcher(transport).fetch(movie)
        }
    }
}

@Suite struct PickingForAppleTV {
    /// (title, seeders, GB)
    private func list(_ groups: [(Int, [(String, Int, Double)])], grabbable: Bool = true) throws -> ReleaseList {
        let json = groups.map { tier, releases in
            let items = releases.enumerated().map { i, r in
                #"{"id":"\#(tier)-\#(i)","title":"\#(r.0)","canGrab":\#(grabbable),"seeders":\#(r.1),"sizeBytes":\#(r.2 * 1e9),"protocol":"torrent"}"#
            }
            return #"{"tier":\#(tier),"label":"t","releases":[\#(items.joined(separator: ","))]}"#
        }
        return try JSONDecoder().decode(ReleaseList.self, from: Data(#"{"state":"ready","groups":[\#(json.joined(separator: ","))]}"#.utf8))
    }

    private let web4K = ("Dune.2021.2160p.WEB-DL.DV.HDR.DDP5.1.Atmos.H.265-GRP", 40, 18.0)
    private let web1080 = ("Dune.2021.1080p.WEB-DL.DDP5.1.H.264-GRP", 80, 7.0)

    @Test func a4KWebReleaseOnA4KTV() throws {
        let l = try list([(2, [web1080]), (3, [web4K])])
        #expect(l.best(screen4K: true)?.title == web4K.0)
        #expect(l.best(screen4K: false)?.title == web1080.0)
    }

    @Test func noDolbyVisionDiscRemuxOrHuge4K() throws {
        let remux = ("Dune.2021.2160p.UHD.BluRay.REMUX.DV.HDR.HEVC.TrueHD.7.1-GRP", 90, 70.0)
        let huge = ("Dune.2021.2160p.BluRay.x265.HDR-GRP", 50, 55.0)
        #expect(try list([(2, [web1080]), (3, [remux, huge])]).best()?.title == web1080.0)
    }

    @Test func videoThatNeedsConvertingComesLast() throws {
        let av1 = ("Dune.2021.1080p.WEB.AV1.Opus-GRP", 300, 4.0)
        let tenBitH264 = ("Dune.2021.1080p.BluRay.10bit.x264-GRP", 200, 9.0)
        let h720 = ("Dune.2021.720p.WEB.h264-GRP", 30, 3.0)
        #expect(try list([(2, [av1, tenBitH264]), (1, [h720])]).best()?.title == h720.0)
    }

    @Test func dtsIsFineButPlainAudioFirst() throws {
        let dts = ("Dune.2021.1080p.BluRay.DTS-HD.MA.5.1.x264-GRP", 300, 12.0)
        #expect(try list([(2, [dts, web1080])]).best()?.title == web1080.0)
        #expect(try list([(2, [dts])]).best()?.title == dts.0)
    }

    @Test func aDeadSwarmIsPassedOver() throws {
        let dead4K = ("Dune.2021.2160p.WEB-DL.HDR.H.265-GRP", 3, 18.0)
        #expect(try list([(2, [web1080]), (3, [dead4K])]).best()?.title == web1080.0)
    }

    @Test func somethingRatherThanNothing() throws {
        let lonely = ("Dune.2021.1080p.WEB.AV1-GRP", 1, 4.0)
        #expect(try list([(2, [lonely])]).best()?.title == lonely.0)
        #expect(try list([(2, [lonely])], grabbable: false).best() == nil)
    }

    @Test func readsNamesTheWayChurnDoes() {
        #expect(AppleTVPick.playback("Show.S01.2160p.WEB.DV.H.265") == .direct)
        #expect(AppleTVPick.playback("Movie.1080p.BluRay.TrueHD.x264") == .audioConversion)
        #expect(AppleTVPick.playback("Movie.1080p.BluRay") == .unknown)
        #expect(AppleTVPick.playback("Movie.2160p.UHD.BluRay.REMUX.DV.HEVC") == .conversion)
        #expect(AppleTVPick.playback("Movie.1080p.XviD") == .conversion)
        #expect(AppleTVPick.playback("Movie.1080p.Hi10P.x264") == .conversion)
    }
}
