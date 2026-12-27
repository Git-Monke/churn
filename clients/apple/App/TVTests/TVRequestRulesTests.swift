import ChurnAPI
import Foundation
import Testing
@testable import Churn

/// What a movie card and a movie's page offer: Download, Try again, or
/// nothing, from `requestStatus(for:)` and `canRequest(_:)`.
@MainActor
@Suite struct TVRequestRulesTests {
    private static let dune = 438_631

    /// A movie Churn already knows about, as search returns it.
    private func known(available: Bool?) throws -> SearchResult {
        var json: [String: Any] = ["key": "movie:\(Self.dune)", "kind": "movie", "title": "Dune",
                                   "tmdbId": Self.dune, "inLibrary": true]
        if let available { json["available"] = available }
        return try decode(SearchResult.self, json)
    }

    @Test func aMovieNobodyAskedForCanBeDownloaded() async throws {
        let rig = await TVRig.ready()
        let dune = try searchResult(id: Self.dune)
        #expect(rig.model.requestStatus(for: dune) == nil)
        #expect(rig.model.canRequest(dune))
    }

    @Test func aMovieAskedForOnTheWebButNeverDownloadedCanBeDownloaded() async throws {
        let rig = await TVRig.ready()
        let dune = try known(available: false)
        #expect(rig.model.requestStatus(for: dune) == nil)
        #expect(rig.model.canRequest(dune))
    }

    @Test func aMovieAlreadyDownloadedCantBeAskedForAgain() async throws {
        let rig = await TVRig.ready()
        #expect(!rig.model.canRequest(try known(available: true)))
    }

    @Test func aShowAlreadyAddedCantBeAskedForAgain() async throws {
        let rig = await TVRig.ready()
        let show = try decode(SearchResult.self, ["key": "series:81189", "kind": "series", "title": "Breaking Bad",
                                                  "tvdbId": 81_189, "inLibrary": true] as [String: Any])
        #expect(!rig.model.canRequest(show))
    }

    @Test func aFailedTryCanBeTriedAgain() async throws {
        let rig = await TVRig.ready()
        rig.churn.answer("POST requests", status: 500, ["error": ["code": "radarr", "message": "Radarr is down."]])
        let dune = try searchResult(id: Self.dune)
        await rig.model.get(dune)
        let status = try #require(rig.model.requestStatus(for: dune))
        #expect(status.canRetry)
        #expect(rig.model.canRequest(dune))
    }

    @Test func aMovieDownloadingCantBeAskedForAgain() async throws {
        let rig = await TVRig.ready()
        rig.churn.answer("GET activity", ["items": [JSON.download(tmdbId: Self.dune)]])
        await rig.model.refreshDownloads()
        let dune = try searchResult(id: Self.dune)
        let status = try #require(rig.model.requestStatus(for: dune))
        #expect(!status.canRetry)
        #expect(!rig.model.canRequest(dune))
    }
}
