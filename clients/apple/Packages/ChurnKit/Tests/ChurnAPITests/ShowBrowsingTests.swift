import ChurnAPI
import Foundation
import Testing

@Suite struct ShowBrowsing {
    /// Episodes 1 to 5 of season 1; `watched` and `missing` are episode numbers.
    func season(watched: Set<Int> = [], missing: Set<Int> = []) throws -> [ShowEpisode] {
        let json = (1...5).map { n in
            let available = !missing.contains(n)
            return """
            {"key":"s1e\(n)","seasonNumber":1,"episodeNumber":\(n),"title":"E\(n)",
             "availability":"\(available ? "jellyfin" : "missing")"\(available ? #","jellyfinId":"j\#(n)""# : ""),
             "played":\(watched.contains(n))}
            """
        }
        return try JSONDecoder().decode([ShowEpisode].self, from: Data("[\(json.joined(separator: ","))]".utf8))
    }

    @Test func theEpisodeInProgressWins() throws {
        #expect(ShowEpisode.start(in: try season(watched: [1, 2]), resumeId: "j5")?.episodeNumber == 5)
    }

    @Test func otherwiseTheNextUnwatchedAfterTheLastWatched() throws {
        // Episode 1 was skipped long ago; 2 and 3 are watched, so 4 is next.
        #expect(ShowEpisode.start(in: try season(watched: [2, 3]), resumeId: nil)?.episodeNumber == 4)
        // A resume id from another season changes nothing here.
        #expect(ShowEpisode.start(in: try season(watched: [2, 3]), resumeId: "elsewhere")?.episodeNumber == 4)
    }

    @Test func episodesThatCantPlayAreSkipped() throws {
        #expect(ShowEpisode.start(in: try season(watched: [1], missing: [2, 3]), resumeId: nil)?.episodeNumber == 4)
    }

    @Test func allWatchedStartsAtTheFirstThatPlays() throws {
        #expect(ShowEpisode.start(in: try season(watched: [1, 2, 3, 4, 5], missing: [1]), resumeId: nil)?.episodeNumber == 2)
    }

    @Test func nothingDownloadedStartsAtTheFirst() throws {
        #expect(ShowEpisode.start(in: try season(missing: [1, 2, 3, 4, 5]), resumeId: nil)?.episodeNumber == 1)
        #expect(ShowEpisode.start(in: [], resumeId: nil) == nil)
    }
}
