import Foundation
import Synchronization
import Testing
@testable import ChurnAPI

private let noon = Date(timeIntervalSince1970: 1_796_558_400) // 2026-12-06T12:00:00Z

/// An episode of season `season` as Churn's show route reports it.
private func episode(_ season: Int, _ number: Int, _ availability: String = "missing",
                     airDate: String? = "2020-01-01", downloading: Bool = false) -> String {
    let air = airDate.map { #","airDate":"\#($0)""# } ?? ""
    let download = downloading ? #","download":{"status":"downloading","progress":40}"# : ""
    return #"{"key":"s\#(season)e\#(number)","seasonNumber":\#(season),"episodeNumber":\#(number),"title":"E\#(number)","availability":"\#(availability)"\#(air)\#(download)}"#
}

private func show(_ episodes: [String], seasons: [Int] = [1]) throws -> ShowDetail {
    let seasonJSON = seasons.map { #"{"seasonNumber":\#($0),"name":"Season \#($0)","episodeCount":3,"availableCount":0}"# }
    let json = #"{"sonarrId":7,"series":{"title":"Show"},"seasons":[\#(seasonJSON.joined(separator: ","))],"episodes":[\#(episodes.joined(separator: ","))]}"#
    return try JSONDecoder().decode(ShowDetail.self, from: Data(json.utf8))
}

/// A release with an explicit episode count, or no count when unknown.
private func release(_ id: String, episodes: Int? = 1, multiSeason: Bool = false, seeders: Int = 20) -> String {
    let count = episodes.map { #""mappedEpisodeCount":\#($0),"# } ?? ""
    return #"{"id":"\#(id)","title":"Show S01 1080p WEB-DL x264","canGrab":true,"seeders":\#(seeders),\#(count)"multiSeason":\#(multiSeason),"searchSeasonNumber":1}"#
}

private func releases(_ items: [String], state: String = "ready",
                      fetchedAt: String = "2026-12-06T11:00:00.000Z") -> FakeTransport.Canned {
    ok(#"{"state":"\#(state)","fetchedAt":"\#(fetchedAt)","groups":[{"tier":2,"label":"1080p","releases":[\#(items.joined(separator: ","))]}]}"#)
}

private let grabbed = ok(#"{"status":"grabbed","title":"Show"}"#)

private func fetcher(_ transport: FakeTransport) -> ShowFetcher {
    ShowFetcher(client: ChurnClient(baseURL: base, token: "t", transport: transport),
                patience: .seconds(10), sleep: { _ in }, now: { noon })
}

private func calls(_ transport: FakeTransport) -> [String] {
    transport.requests.map { request in
        let query = request.url?.query.map { "?\($0)" } ?? ""
        return "\(request.httpMethod ?? "GET") \(request.url!.path)\(query)"
    }
}

private func body(_ request: URLRequest?) -> String {
    request?.httpBody.map { String(decoding: $0, as: UTF8.self) } ?? ""
}

/// A grab's JSON body, keys in order.
private func grab(_ request: URLRequest?) throws -> String {
    let data = try #require(request?.httpBody)
    let object = try JSONSerialization.jsonObject(with: data)
    let sorted = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    return String(decoding: sorted, as: UTF8.self)
}

@Suite struct GettingASeason {
    let pack = #"{"id":"pack","title":"Show S01 1080p HEVC","canGrab":true,"seeders":20,"seasonLabel":"Season 1","mappedEpisodeCount":0,"multiSeason":false,"searchSeasonNumber":1}"#

    @Test func aSeasonWithNoIndividualNumbersUsesOneDownload() async throws {
        let detail = try show([episode(1, 1), episode(1, 2), episode(1, 3)])
        let transport = FakeTransport([releases([release("ep"), pack]), grabbed])
        let outcome = try await fetcher(transport).season(1, of: detail, sonarrId: 7)
        #expect(outcome.wholeSeason)
        #expect(transport.requests.count == 2)
        #expect(try grab(transport.requests.last) == #"{"releaseId":"pack","searchSeasonNumber":1,"seasonNumber":1}"#)
    }

    @Test func zeroAloneDoesNotIdentifyASeasonPack() throws {
        for item in [release("unknown", episodes: 0),
                     pack.replacingOccurrences(of: "Season 1", with: "Season 2"),
                     pack.replacingOccurrences(of: #""multiSeason":false"#, with: #""multiSeason":true"#),
                     pack.replacingOccurrences(of: #""searchSeasonNumber":1"#, with: #""searchSeasonNumber":2"#),
                     pack.replacingOccurrences(of: #""mappedEpisodeCount":0"#, with: #""episodeLabel":"S01E02""#),
                     pack.replacingOccurrences(of: #""mappedEpisodeCount":0"#, with: #""mappedEpisodeCount":0,"episodeLabel":"S01E02""#)] {
            let json = #"{"state":"ready","groups":[{"tier":2,"label":"1080p","releases":[\#(item)]}]}"#
            let list = try JSONDecoder().decode(ReleaseList.self, from: Data(json.utf8))
            #expect(list.bestWholeSeason(season: 1, episodeCount: 3) == nil)
            #expect(list.bestEpisode() == nil)
        }
    }

    @Test func oneDownloadHoldsTheWholeSeasonWhenThereIsAGoodOne() async throws {
        let detail = try show([episode(1, 1), episode(1, 2), episode(1, 3)])
        let transport = FakeTransport([releases([release("ep"), release("pack", episodes: 3)]), grabbed])
        let outcome = try await fetcher(transport).season(1, of: detail, sonarrId: 7)

        #expect(outcome == ShowFetchOutcome(wholeSeason: true, started: ["s1e1", "s1e2", "s1e3"]))
        #expect(calls(transport) == [
            "GET /api/v1/library/shows/sonarr/7/releases?season=1",
            "POST /api/v1/library/shows/sonarr/7/releases/grab",
        ])
        #expect(try grab(transport.requests.last) == #"{"releaseId":"pack","searchSeasonNumber":1,"seasonNumber":1}"#)
    }

    @Test func withoutAWholeSeasonEachEpisodeIsGot() async throws {
        let detail = try show([episode(1, 1), episode(1, 2)])
        let transport = FakeTransport([
            releases([release("ep")]),
            releases([release("one")]), grabbed,
            releases([]),
        ])
        let steps = Mutex<[ShowFetchStep]>([])
        let outcome = try await fetcher(transport).season(1, of: detail, sonarrId: 7) { step in steps.withLock { $0.append(step) } }

        #expect(outcome == ShowFetchOutcome(started: ["s1e1"], notFound: ["s1e2"]))
        #expect(steps.withLock { $0 } == [.finding, .starting(done: 0, total: 2), .starting(done: 1, total: 2)])
        #expect(calls(transport) == [
            "GET /api/v1/library/shows/sonarr/7/releases?season=1",
            "GET /api/v1/library/shows/sonarr/7/releases?season=1&episode=1",
            "POST /api/v1/library/shows/sonarr/7/releases/grab",
            "GET /api/v1/library/shows/sonarr/7/releases?season=1&episode=2",
        ])
        #expect(try grab(transport.requests[2]) == #"{"episodeNumber":1,"releaseId":"one","searchSeasonNumber":1,"seasonNumber":1}"#)
    }

    @Test func aPartlyHereSeasonOnlyGetsWhatIsMissing() async throws {
        // Episode 1 is downloaded and 2 on its way: a whole season would download them twice.
        // So it doesn't search for one at all.
        let detail = try show([episode(1, 1, "jellyfin"), episode(1, 2, downloading: true), episode(1, 3)])
        let transport = FakeTransport([releases([release("three")]), grabbed])
        let outcome = try await fetcher(transport).season(1, of: detail, sonarrId: 7)
        #expect(outcome == ShowFetchOutcome(started: ["s1e3"]))
        #expect(calls(transport).first == "GET /api/v1/library/shows/sonarr/7/releases?season=1&episode=3")
    }

    @Test func aSearchThatNeverFinishesStopsEverything() async throws {
        // Patience is 10 s at 2 s a poll: the first answer and five more, all still searching.
        let detail = try show([episode(1, 1), episode(1, 2), episode(1, 3)])
        let transport = FakeTransport(Array(repeating: releases([], state: "searching"), count: 6))
        await #expect(throws: ShowFetchError.stillSearching) {
            try await fetcher(transport).season(1, of: detail, sonarrId: 7)
        }
        #expect(transport.requests.count == 6)
        #expect(!calls(transport).contains { $0.contains("episode=") })
    }

    @Test func anOldSearchThatFoundNothingIsDoneAgain() async throws {
        let detail = try show([episode(1, 1)])
        let transport = FakeTransport([
            releases([], fetchedAt: "2026-12-05T00:00:00.000Z"),
            releases([release("pack", episodes: 1)]), grabbed,
        ])
        let outcome = try await fetcher(transport).season(1, of: detail, sonarrId: 7)
        #expect(outcome.wholeSeason)
        #expect(calls(transport).prefix(2) == [
            "GET /api/v1/library/shows/sonarr/7/releases?season=1",
            "POST /api/v1/library/shows/sonarr/7/releases/refresh?season=1",
        ])
    }

    @Test func aRecentSearchThatFoundNothingIsNotDoneAgain() async throws {
        let detail = try show([episode(1, 1)])
        let transport = FakeTransport([releases([]), releases([])])
        let outcome = try await fetcher(transport).season(1, of: detail, sonarrId: 7)
        #expect(outcome == ShowFetchOutcome(notFound: ["s1e1"]))
        #expect(!calls(transport).contains { $0.contains("refresh") })
    }

    @Test func episodesNotAiredYetAreLeftAndDontStopAWholeSeason() async throws {
        let detail = try show([episode(1, 1), episode(1, 2), episode(1, 3, "upcoming", airDate: "2027-03-01")])
        let transport = FakeTransport([releases([release("pack", episodes: 2)]), grabbed])
        let outcome = try await fetcher(transport).season(1, of: detail, sonarrId: 7)
        #expect(outcome == ShowFetchOutcome(wholeSeason: true, started: ["s1e1", "s1e2"]))
    }

    @Test func aSeasonThatIsAllHereAsksNothing() async throws {
        let detail = try show([episode(1, 1, "jellyfin")])
        let transport = FakeTransport([])
        #expect(try await fetcher(transport).season(1, of: detail, sonarrId: 7) == ShowFetchOutcome())
        #expect(transport.requests.isEmpty)
    }

    @Test func waitsForChurnsSearchToFinish() async throws {
        let detail = try show([episode(1, 1)])
        let transport = FakeTransport([releases([], state: "searching"), releases([release("pack", episodes: 1)]), grabbed])
        let outcome = try await fetcher(transport).season(1, of: detail, sonarrId: 7)
        #expect(outcome.wholeSeason)
    }

    @Test func aReleaseSpanningSeasonsIsNotASeason() async throws {
        let detail = try show([episode(1, 1)])
        let transport = FakeTransport([releases([release("all", episodes: 1, multiSeason: true)]), releases([])])
        let outcome = try await fetcher(transport).season(1, of: detail, sonarrId: 7)
        #expect(outcome == ShowFetchOutcome(notFound: ["s1e1"]))
    }
}

@Suite struct GettingEpisodes {
    @Test func oneEpisode() async throws {
        let detail = try show([episode(1, 2)])
        let transport = FakeTransport([releases([release("pack", episodes: 3), release("two")]), grabbed])
        let outcome = try await fetcher(transport).episode(detail.episodes[0], sonarrId: 7)
        #expect(outcome == ShowFetchOutcome(started: ["s1e2"]))
        #expect(body(transport.requests.last).contains(#""releaseId":"two""#))
    }

    @Test func aDownloadChurnCouldntMatchIsNeverTakenForAnEpisode() async throws {
        // It may be a whole season.
        let detail = try show([episode(1, 2)])
        let transport = FakeTransport([releases([release("unknown", episodes: nil, seeders: 99)])])
        let outcome = try await fetcher(transport).episode(detail.episodes[0], sonarrId: 7)
        #expect(outcome == ShowFetchOutcome(notFound: ["s1e2"]))
        #expect(transport.requests.count == 1)
    }

    @Test func cancellingStopsTheDownload() async throws {
        let transport = FakeTransport([ok("{}")])
        try await ChurnClient(baseURL: base, token: "t", transport: transport)
            .cancelEpisodeDownload(sonarrId: 7, season: 1, episode: 2)
        #expect(calls(transport) == ["DELETE /api/v1/library/shows/sonarr/7/episodes/1/2/download"])
    }

    @Test func allSeasonsGoInOrderWithSpecialsLast() async throws {
        let detail = try show([episode(0, 1), episode(2, 1), episode(1, 1)], seasons: [0, 2, 1])
        let transport = FakeTransport([
            releases([release("s1", episodes: 1)]), grabbed,
            releases([release("s2", episodes: 1)]), grabbed,
            releases([release("s0", episodes: 1)]), grabbed,
        ])
        let outcome = try await fetcher(transport).allSeasons(of: detail, sonarrId: 7)
        #expect(outcome.started == ["s1e1", "s2e1", "s0e1"])
        #expect(calls(transport).filter { $0.hasPrefix("GET") } == [
            "GET /api/v1/library/shows/sonarr/7/releases?season=1",
            "GET /api/v1/library/shows/sonarr/7/releases?season=2",
            "GET /api/v1/library/shows/sonarr/7/releases?season=0",
        ])
    }
}

@Suite struct GettingSeveralSeasons {
    @Test func aSeasonThatFailsKeepsWhatEarlierSeasonsStarted() async throws {
        let detail = try show([episode(1, 1), episode(2, 1)], seasons: [1, 2])
        // Season 1 starts; season 2's search never finishes (six polls at 2 s, patience 10 s).
        let transport = FakeTransport([releases([release("s1", episodes: 1)]), grabbed]
            + Array(repeating: releases([], state: "searching"), count: 6))
        do {
            _ = try await fetcher(transport).allSeasons(of: detail, sonarrId: 7)
            Issue.record("expected it to stop")
        } catch let stopped as ShowFetchStopped {
            #expect(stopped.outcome.started == ["s1e1"])
            #expect(stopped.error as? ShowFetchError == .stillSearching)
        }
    }

    @Test func aFirstSeasonThatFailsThrowsItsOwnError() async throws {
        let detail = try show([episode(1, 1)])
        let transport = FakeTransport(Array(repeating: releases([], state: "searching"), count: 6))
        await #expect(throws: ShowFetchError.stillSearching) {
            try await fetcher(transport).allSeasons(of: detail, sonarrId: 7)
        }
    }
}

@Suite struct EpisodeState {
    @Test func gettableMeansAiredMissingAndNotOnItsWay() throws {
        let detail = try show([
            episode(1, 1), episode(1, 2, "jellyfin"), episode(1, 3, downloading: true),
            episode(1, 4, "upcoming"), episode(1, 5, airDate: "2027-01-01"), episode(1, 6, airDate: nil),
        ])
        #expect(detail.episodes.map { $0.gettable(now: noon) } == [true, false, false, false, false, true])
    }

    @Test func importedEpisodesAreNotRequestedAgain() async throws {
        let detail = try show([#"{"key":"s1e1","seasonNumber":1,"episodeNumber":1,"title":"E1","availability":"missing","imported":true}"#])
        let transport = FakeTransport([])
        let getter = fetcher(transport)
        let episode = try #require(detail.episodes.first)
        #expect(!episode.playable)
        #expect(!episode.gettable(now: noon))
        #expect(try await getter.episode(episode, sonarrId: 7) == ShowFetchOutcome())
        #expect(try await getter.allSeasons(of: detail, sonarrId: 7) == ShowFetchOutcome())
        #expect(transport.requests.isEmpty)
    }

    @Test func showsFromOlderChurnStillDecode() throws {
        let json = #"{"series":{"title":"Show"},"seasons":[{"seasonNumber":1,"name":"Season 1","episodeCount":1,"availableCount":1}],"episodes":[{"key":"k","seasonNumber":1,"episodeNumber":1,"title":"E","availability":"jellyfin"}]}"#
        let detail = try JSONDecoder().decode(ShowDetail.self, from: Data(json.utf8))
        #expect(detail.sonarrId == nil)
        #expect(detail.episodes[0].download == nil)
    }
}
