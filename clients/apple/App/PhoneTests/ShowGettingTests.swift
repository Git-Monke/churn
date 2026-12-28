import ChurnAPI
import Foundation
import Synchronization
import Testing
@testable import Churn

/// What a show page offers: Get, a download's progress, Play or an air date,
/// and Get Season with its size, from Churn's answers.
@MainActor
@Suite struct ShowGettingTests {
    private static let noon = Date(timeIntervalSince1970: 1_796_558_400) // 2026-12-06T12:00:00Z
    private static let base = URL(string: "https://churn.example.net")!

    /// Answers each request from a list, in order, and keeps the requests.
    private final class Answers: HTTPTransport {
        private let state: Mutex<(answers: [String], seen: [URLRequest])>
        init(_ answers: [String]) { state = Mutex((answers, [])) }
        var seen: [URLRequest] { state.withLock { $0.seen } }

        func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
            let body = state.withLock { s -> String? in
                s.seen.append(request)
                return s.answers.isEmpty ? nil : s.answers.removeFirst()
            }
            guard let body else { throw URLError(.cannotConnectToHost) }
            return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
    }

    private static func episode(_ number: Int, _ availability: String = "missing", air: String = "2020-01-01",
                                downloading: Double? = nil, jellyfin: Bool = false) -> String {
        let download = downloading.map { #","download":{"status":"downloading","progress":\#($0)}"# } ?? ""
        let id = jellyfin ? #","jellyfinId":"j\#(number)""# : ""
        return #"{"key":"e\#(number)","seasonNumber":1,"episodeNumber":\#(number),"title":"E\#(number)","availability":"\#(availability)","airDate":"\#(air)"\#(download)\#(id)}"#
    }

    private static func show(_ episodes: [String], sonarrId: Int? = 7) -> String {
        let id = sonarrId.map { #""sonarrId":\#($0),"# } ?? ""
        return #"{\#(id)"series":{"title":"Show"},"seasons":[{"seasonNumber":1,"name":"Season 1","episodeCount":\#(episodes.count),"availableCount":0}],"episodes":[\#(episodes.joined(separator: ","))]}"#
    }

    private static let wholeSeason = #"{"state":"ready","fetchedAt":"2026-12-06T11:00:00.000Z","groups":[{"tier":2,"label":"1080p","releases":[{"id":"pack","title":"Show.S01.1080p.WEB-DL.x264","canGrab":true,"seeders":40,"sizeBytes":8000000000,"mappedEpisodeCount":3,"multiSeason":false,"searchSeasonNumber":1}]}]}"#

    private func getting(_ answers: [String], source: ShowGetting.Source = .jellyfin("s"),
                         screen4K: Bool = true) -> (ShowGetting, Answers) {
        let transport = Answers(answers)
        let client = ChurnClient(baseURL: Self.base, token: "t", transport: transport)
        let noon = Self.noon
        let fetcher = ShowFetcher(client: client, screen4K: screen4K, sleep: { _ in }, now: { noon })
        return (ShowGetting(source: source, client: client, screen4K: screen4K, fetcher: fetcher, now: { noon }), transport)
    }

    @Test func eachEpisodeOffersWhatItCan() async {
        let (getting, _) = getting([Self.show([
            Self.episode(1, "jellyfin", jellyfin: true), Self.episode(2, downloading: 40),
            Self.episode(3), Self.episode(4, "upcoming", air: "2027-03-01"),
        ])])
        await getting.load()
        #expect(getting.episodes(in: 1).map(getting.action(for:)) == [.play, .downloading(0.4), .get, .upcoming("2027-03-01")])
        let lines = getting.episodes(in: 1).map { getting.statusLine(for: $0, runtime: { "\($0) min" }) }
        #expect(lines[1] == "Downloading · 40%")
        #expect(lines[2] == "Not downloaded")
        #expect(lines[3].hasPrefix("Airs "))
    }

    @Test func downloadPercentagesAreConvertedExactlyOnce() async {
        let (getting, _) = getting([Self.show([
            Self.episode(1, downloading: 1), Self.episode(2, downloading: 80),
            Self.episode(3, downloading: 100),
        ])])
        await getting.load()
        #expect(getting.episodes(in: 1).map(getting.action(for:)) == [.downloading(0.01), .downloading(0.8), .downloading(1)])
    }

    @Test func aScanKeepsRefreshingUntilTheImportedEpisodeCanPlay() async throws {
        let scanning = #"{"series":{"title":"Show"},"scanning":true,"seasons":[],"episodes":[]}"#
        let importing = #"{"key":"e1","seasonNumber":1,"episodeNumber":1,"title":"E1","availability":"missing","download":{"status":"importing","progress":100}}"#
        let imported = #"{"key":"e1","seasonNumber":1,"episodeNumber":1,"title":"E1","availability":"missing","imported":true}"#
        let (getting, _) = getting([scanning, Self.show([importing]), Self.show([imported]),
                                    Self.show([Self.episode(1, "jellyfin", jellyfin: true)])])
        await getting.load()
        #expect(getting.busy)
        for _ in 0..<2 {
            await getting.load()
            let episode = try #require(getting.episodes(in: 1).first)
            #expect(getting.action(for: episode) == .importing)
            #expect(getting.action(for: 1) == .none)
            #expect(getting.busy)
        }
        await getting.load()
        #expect(getting.episodes(in: 1).map(getting.action(for:)) == [.play])
        #expect(!getting.busy)
    }

    @Test func stalledImportStopsCheckingAndCanBeRetriedWithoutDownloadingAgain() async throws {
        let importing = Self.show([#"{"key":"e1","seasonNumber":1,"episodeNumber":1,"title":"E1","availability":"missing","download":{"status":"importing","progress":100}}"#])
        let imported = Self.show([#"{"key":"e1","seasonNumber":1,"episodeNumber":1,"title":"E1","availability":"missing","imported":true}"#])
        let ready = Self.show([Self.episode(1, "jellyfin", jellyfin: true)])
        let (getting, transport) = getting([importing] + Array(repeating: imported, count: 30) + [ready])
        await getting.load()
        for _ in 0..<29 { await getting.pollIfNeeded() }
        #expect(getting.busy)
        #expect(!getting.libraryDelayed)
        await getting.pollIfNeeded()
        #expect(getting.libraryDelayed)
        #expect(!getting.busy)
        let episode = try #require(getting.episodes(in: 1).first)
        #expect(getting.action(for: episode) == .delayed)
        #expect(getting.action(for: 1) == .none)
        await getting.pollIfNeeded()
        #expect(transport.seen.count == 31)
        await getting.checkLibraryAgain()
        #expect(transport.seen.count == 32)
        #expect(transport.seen.allSatisfy { $0.httpMethod == "GET" })
        #expect(getting.episodes(in: 1).map(getting.action(for:)) == [.play])
        #expect(!getting.libraryDelayed)
        #expect(!getting.busy)
    }

    @Test func scanStopsEvenWhenRefreshesFail() async {
        let scanning = #"{"series":{"title":"Show"},"scanning":true,"seasons":[],"episodes":[]}"#
        let (getting, transport) = getting([scanning])
        await getting.load()
        #expect(getting.scanning)
        for _ in 0..<31 { await getting.pollIfNeeded() }
        #expect(transport.seen.count == 31)
        #expect(!getting.scanning)
        #expect(getting.libraryDelayed)
        #expect(!getting.busy)
    }

    @Test func aStalledImportDoesNotStopOtherDownloadsOrNewImports() async {
        let first = #"{"key":"e1","seasonNumber":1,"episodeNumber":1,"title":"E1","availability":"missing","imported":true}"#
        let second = #"{"key":"e2","seasonNumber":1,"episodeNumber":2,"title":"E2","availability":"missing","imported":true}"#
        let active = Self.show([first, Self.episode(2, downloading: 1)])
        let (getting, _) = getting(Array(repeating: active, count: 31) + [Self.show([first, second])])
        await getting.load()
        for _ in 0..<30 { await getting.pollIfNeeded() }
        #expect(getting.episodes(in: 1).map(getting.action(for:)) == [.delayed, .downloading(0.01)])
        #expect(getting.busy)
        await getting.pollIfNeeded()
        #expect(getting.episodes(in: 1).map(getting.action(for:)) == [.delayed, .importing])
        #expect(getting.busy)
    }

    @Test func aShowSonarrDoesntHaveOffersNothingToGet() async {
        let (getting, _) = getting([Self.show([Self.episode(1)], sonarrId: nil)])
        await getting.load()
        #expect(!getting.canGet)
        #expect(getting.action(for: getting.episodes(in: 1)[0]) == .notFound)
        #expect(getting.action(for: 1) == .none)
    }

    @Test func aWholeSeasonShowsItsSizeOnlyWhileOneDownloadWouldGetIt() async {
        let (getting, _) = getting([Self.show([Self.episode(1), Self.episode(2), Self.episode(3)]), Self.wholeSeason])
        await getting.load()
        await getting.prepare(season: 1)
        #expect(getting.action(for: 1) == .get(count: 3, bytes: 8_000_000_000))
        #expect(getting.seasonButton(for: getting.seasons[0])?.detail.hasPrefix("3 episodes · ≈8") == true)

        let (partly, _) = self.getting([Self.show([Self.episode(1, downloading: 10), Self.episode(2), Self.episode(3)])])
        await partly.load()
        await partly.prepare(season: 1)
        #expect(partly.action(for: 1) == .get(count: 2, bytes: nil))
    }

    @Test func automaticUsesNativePixelsInEitherOrientation() {
        #expect(!PhoneModel.supports4K(pixels: CGSize(width: 1290, height: 2796)))
        #expect(!PhoneModel.supports4K(pixels: CGSize(width: 3840, height: 1600)))
        #expect(PhoneModel.supports4K(pixels: CGSize(width: 2160, height: 3840)))
        #expect(PhoneModel.supports4K(pixels: CGSize(width: 3840, height: 2160)))
    }

    @Test func oneTimeSeasonChoiceReachesTheRequest() async throws {
        let show = Self.show([Self.episode(1), Self.episode(2), Self.episode(3)])
        let choices = Self.wholeSeason.replacingOccurrences(of: #""groups":["#,
            with: #""downloadQuality":"saveSpace","groups":[{"tier":3,"label":"4K","releases":[{"id":"uhd","title":"Show.S01.2160p.HEVC","canGrab":true,"seeders":40,"sizeBytes":18000000000,"mappedEpisodeCount":3,"searchSeasonNumber":1}]},"#)
        let (getting, transport) = getting([show, choices, #"{"status":"grabbed","title":"Show"}"#, show], screen4K: false)
        await getting.load()
        await getting.getSeason(1, quality: .bestQuality)
        let data = try #require(transport.seen.first { $0.url?.lastPathComponent == "grab" }?.httpBody)
        let body = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        #expect(body?["releaseId"] as? String == "uhd")
    }

    @Test func gettingASeasonStartsItAndReloads() async {
        let (getting, transport) = getting([
            Self.show([Self.episode(1), Self.episode(2), Self.episode(3)]),
            Self.wholeSeason, #"{"status":"grabbed","title":"Show"}"#,
            Self.show([Self.episode(1, downloading: 0), Self.episode(2, downloading: 0), Self.episode(3, downloading: 0)]),
        ])
        await getting.load()
        await getting.getSeason(1)
        #expect(transport.seen.map { $0.url!.path }.contains("/api/v1/library/shows/sonarr/7/releases/grab"))
        #expect(getting.action(for: 1) == .none)
        #expect(getting.notice == nil)
    }

    @Test func episodesWithNoDownloadSaySo() async {
        let empty = #"{"state":"ready","fetchedAt":"2026-12-06T11:00:00.000Z","groups":[]}"#
        let (getting, _) = getting([Self.show([Self.episode(1)]), empty, Self.show([Self.episode(1)])])
        await getting.load()
        await getting.getEpisode(getting.episodes(in: 1)[0])
        #expect(getting.action(for: getting.episodes(in: 1)[0]) == .notFound)
        #expect(getting.notice != nil)
    }

    private static let found = try! JSONDecoder().decode(SearchResult.self, from: Data(
        #"{"key":"tvdb:5","kind":"series","title":"Show","tvdbId":5}"#.utf8))

    @Test func aShowFromSearchIsAddedThenOpened() async {
        let (getting, transport) = getting([#"{"status":"added","title":"Show","id":9}"#, Self.show([Self.episode(1)], sonarrId: 9)],
                                           source: .search(Self.found))
        await getting.load()
        #expect(transport.seen.map { "\($0.httpMethod ?? "") \($0.url!.path)" } == [
            "POST /api/v1/requests", "GET /api/v1/library/shows/sonarr/9",
        ])
        #expect(getting.sonarrId == 9)
        #expect(getting.problem == nil)
        #expect(getting.canGet)
    }

    @Test func aShowChurnCouldntAddSaysSo() async {
        let (getting, transport) = getting([#"{"status":"added","title":"Show"}"#], source: .search(Self.found))
        await getting.load()
        #expect(getting.detail == nil)
        #expect(getting.problem != nil)
        #expect(transport.seen.count == 1)
    }

    @Test func allSeasonsAreGotAndThePageReloads() async {
        let (getting, transport) = getting([
            Self.show([Self.episode(1)]), Self.wholeSeason, #"{"status":"grabbed","title":"Show"}"#,
            Self.show([Self.episode(1, downloading: 0)]),
        ])
        await getting.load()
        await getting.getAllSeasons()
        #expect(transport.seen.map { $0.url!.path }.filter { $0.hasSuffix("/grab") }.count == 1)
        #expect(getting.action(for: getting.episodes(in: 1)[0]) == .downloading(0))
    }

    @Test func allSeasonsStoppingPartwaySaysWhatStarted() async {
        let searching = #"{"state":"searching","fetchedAt":"2026-12-06T11:00:00.000Z","groups":[]}"#
        let two = #"{"sonarrId":7,"series":{"title":"Show"},"seasons":[{"seasonNumber":1,"name":"Season 1","episodeCount":1,"availableCount":0},{"seasonNumber":2,"name":"Season 2","episodeCount":1,"availableCount":0}],"episodes":[\#(Self.episode(1)),{"key":"s2","seasonNumber":2,"episodeNumber":1,"title":"S2","availability":"missing","airDate":"2020-01-01"}]}"#
        let single = #"{"state":"ready","fetchedAt":"2026-12-06T11:00:00.000Z","groups":[{"tier":2,"label":"1080p","releases":[{"id":"one","title":"Show.S01E01.1080p.WEB-DL.x264","canGrab":true,"seeders":40,"sizeBytes":2000000000,"mappedEpisodeCount":1,"multiSeason":false,"searchSeasonNumber":1}]}]}"#
        // Patience is 120 s at 2 s a poll: 61 answers still searching.
        let (getting, _) = getting([two, single, #"{"status":"grabbed","title":"Show"}"#]
            + Array(repeating: searching, count: 61) + [two])
        await getting.load()
        await getting.getAllSeasons()
        #expect(getting.notice?.hasPrefix("1 episode on its way.") == true)
        #expect(!getting.busy)
    }

    @Test func allSeasonsStoppingPartwaySaysWhatHadNoDownload() async {
        let searching = #"{"state":"searching","fetchedAt":"2026-12-06T11:00:00.000Z","groups":[]}"#
        let empty = #"{"state":"ready","fetchedAt":"2026-12-06T11:00:00.000Z","groups":[]}"#
        let two = #"{"sonarrId":7,"series":{"title":"Show"},"seasons":[{"seasonNumber":1,"name":"Season 1","episodeCount":1,"availableCount":0},{"seasonNumber":2,"name":"Season 2","episodeCount":1,"availableCount":0}],"episodes":[\#(Self.episode(1)),{"key":"s2","seasonNumber":2,"episodeNumber":1,"title":"S2","availability":"missing","airDate":"2020-01-01"}]}"#
        // Season 1 has no download at all; season 2's search never finishes.
        let (getting, _) = getting([two, empty, empty] + Array(repeating: searching, count: 61) + [two])
        await getting.load()
        await getting.getAllSeasons()
        #expect(getting.notice?.hasPrefix("Churn found no download of this episode yet.") == true)
        #expect(getting.action(for: getting.episodes(in: 1)[0]) == .notFound)
    }

    @Test func stoppingADownloadReloadsThePage() async {
        let (getting, transport) = getting([
            Self.show([Self.episode(2, downloading: 30)]), "{}", Self.show([Self.episode(2)]),
        ])
        await getting.load()
        await getting.cancel(getting.episodes(in: 1)[0])
        #expect(transport.seen[1].httpMethod == "DELETE")
        #expect(transport.seen[1].url!.path == "/api/v1/library/shows/sonarr/7/episodes/1/2/download")
        #expect(getting.action(for: getting.episodes(in: 1)[0]) == .get)
    }

    /// A season's 1080p and 4K downloads, 8 GB and 15 GB.
    private static let twoSizes = #"{"state":"ready","fetchedAt":"2026-12-06T11:00:00.000Z","groups":[{"tier":3,"label":"2160p","releases":[{"id":"uhd","title":"Show.S01.2160p.WEB-DL.DDP5.1.H.265","canGrab":true,"seeders":40,"sizeBytes":15000000000,"mappedEpisodeCount":3,"multiSeason":false,"searchSeasonNumber":1}]},{"tier":2,"label":"1080p","releases":[{"id":"hd","title":"Show.S01.1080p.WEB-DL.x264","canGrab":true,"seeders":40,"sizeBytes":8000000000,"mappedEpisodeCount":3,"multiSeason":false,"searchSeasonNumber":1}]}]}"#

    @Test func theSeasonSizeIsTheDownloadThisScreenWouldGet() async {
        let three = Self.show([Self.episode(1), Self.episode(2), Self.episode(3)])
        let (hd, _) = getting([three, Self.twoSizes], screen4K: false)
        await hd.load()
        await hd.prepare(season: 1)
        #expect(hd.action(for: 1) == .get(count: 3, bytes: 8_000_000_000))

        let (uhd, _) = getting([three, Self.twoSizes], screen4K: true)
        await uhd.load()
        await uhd.prepare(season: 1)
        #expect(uhd.action(for: 1) == .get(count: 3, bytes: 15_000_000_000))
    }

    @Test func specialsComeLast() {
        let decode = { (n: Int) in
            try! JSONDecoder().decode(ShowSeason.self, from: Data(#"{"seasonNumber":\#(n),"name":"S\#(n)","episodeCount":1,"availableCount":0}"#.utf8))
        }
        #expect(ShowFetcher.seasonOrder([decode(0), decode(2), decode(1)]).map(\.seasonNumber) == [1, 2, 0])
    }
}
