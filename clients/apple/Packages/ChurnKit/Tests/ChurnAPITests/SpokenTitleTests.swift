@testable import ChurnAPI
import Foundation
import Testing

private func library(_ items: [(name: String, type: String, year: Int?)]) throws -> [LibraryItem] {
    let rows = items.enumerated().map { i, item in
        #"{"id":"j\#(i)","name":"\#(item.name)","type":"\#(item.type)","year":\#(item.year.map(String.init) ?? "null")}"#
    }
    return try JSONDecoder().decode([LibraryItem].self, from: Data("[\(rows.joined(separator: ","))]".utf8))
}

@Suite struct SpokenTitles {
    @Test func forgivesWhatSpeechLoses() throws {
        let lib = try library([("Amélie", "Movie", 2001), ("The Bear", "Series", 2022),
                               ("Law & Order", "Series", 1990), ("Spider-Man: No Way Home", "Movie", 2021)])
        #expect(SpokenTitle.match("amelie", in: lib)?.name == "Amélie")
        #expect(SpokenTitle.match("bear", in: lib)?.name == "The Bear")
        #expect(SpokenTitle.match("the bear", in: lib)?.name == "The Bear")
        #expect(SpokenTitle.match("law and order", in: lib)?.name == "Law & Order")
        #expect(SpokenTitle.match("spider man no way home", in: lib)?.name == "Spider-Man: No Way Home")
    }

    @Test func anExactNameBeatsALongerOne() throws {
        let lib = try library([("Alien Nation", "Movie", 1988), ("Alien", "Movie", 1979), ("Aliens", "Movie", 1986)])
        #expect(SpokenTitle.match("alien", in: lib)?.name == "Alien")
        #expect(SpokenTitle.match("aliens", in: lib)?.name == "Aliens")
    }

    @Test func partsOfWordsDoNotCount() throws {
        let lib = try library([("Heat", "Movie", 1995)])
        #expect(SpokenTitle.match("eat", in: lib) == nil)
        #expect(SpokenTitle.match("a", in: lib) == nil)
        #expect(SpokenTitle.match("", in: lib) == nil)
    }

    @Test func theAskedForKindBreaksATie() throws {
        let lib = try library([("Fargo", "Movie", 1996), ("Fargo", "Series", 2014)])
        #expect(SpokenTitle.match("fargo", in: lib, kind: .series)?.type == .series)
        #expect(SpokenTitle.match("fargo", in: lib, kind: .movie)?.type == .movie)
    }

    @Test func otherwiseTheNewerOne() throws {
        let lib = try library([("Dune", "Movie", 1984), ("Dune", "Movie", 2021)])
        #expect(SpokenTitle.match("dune", in: lib)?.year == 2021)
    }

    @Test func aStartBeatsAMiddle() throws {
        let lib = try library([("Return of the Jedi", "Movie", 1983), ("Jedi Training", "Movie", 2010)])
        #expect(SpokenTitle.match("jedi", in: lib)?.name == "Jedi Training")
    }
}
