@testable import ChurnAPI
import Foundation
import Testing

@Suite struct ReadyNoticeTests {
    func arrival(_ kind: SearchResult.Kind, _ id: Int, _ title: String) -> Arrival {
        let result = SearchResult(key: "\(kind == .movie ? "movie" : "series"):\(id)", kind: kind, title: title,
                                  year: 2024, overview: nil, imageUrl: "/img/\(id)", inLibrary: false,
                                  available: false, tmdbId: kind == .movie ? id : nil,
                                  tvdbId: kind == .series ? id : nil, genres: nil)
        return Arrival(result, at: Date(timeIntervalSince1970: 0))
    }

    @Test func namedForTheTitleWithItsPoster() {
        let notice = ReadyNotice(arrival(.movie, 7, "Dune"))
        #expect(notice.title == "Dune")
        #expect(notice.body == "Ready to watch.")
        #expect(notice.imageUrl == "/img/7")
        #expect(notice.key == "movie:7")
    }

    @Test func aShowToo() {
        let notice = ReadyNotice(arrival(.series, 9, "Severance"))
        #expect(notice.title == "Severance")
        #expect(notice.key == "series:9")
    }

    @Test func oneIdPerTitleThatLeadsBackToIt() {
        let dune = ReadyNotice(arrival(.movie, 7, "Dune"))
        let up = ReadyNotice(arrival(.movie, 8, "Up"))
        #expect(dune.id != up.id)
        #expect(dune.id == ReadyNotice(arrival(.movie, 7, "Dune")).id)
        #expect(ReadyNotice.key(fromId: dune.id) == "movie:7")
        #expect(ReadyNotice.key(fromId: "something-else") == nil)
    }
}
