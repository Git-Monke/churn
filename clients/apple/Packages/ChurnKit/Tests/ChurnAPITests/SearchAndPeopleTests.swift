import ChurnAPI
import Foundation
import Testing

private func decode<T: Decodable>(_ json: String, as _: T.Type = T.self) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
}

private func library(_ items: [(String, Int?)]) throws -> [LibraryItem] {
    let rows = items.enumerated().map { i, item in
        #"{"id":"j\#(i)","name":"\#(item.0)","type":"Movie","year":\#(item.1.map(String.init) ?? "null")}"#
    }
    return try decode("[\(rows.joined(separator: ","))]")
}

private func results(_ items: [(String, Int?)]) throws -> [SearchResult] {
    let rows = items.enumerated().map { i, item in
        #"{"key":"r\#(i)","kind":"movie","service":"radarr","title":"\#(item.0)","year":\#(item.1.map(String.init) ?? "null"),"inLibrary":false}"#
    }
    return try decode("[\(rows.joined(separator: ","))]")
}

@Suite struct Searching {
    @Test func libraryFirstThenWhatIsNotInIt() throws {
        let lib = try library([("Amélie", 2001), ("Alien", 1979), ("Heat", 1995)])
        let found = try results([("Amelie", 2001), ("Alien", 1979), ("Aliens", 1986)])
        let matches = SearchMatches(query: "  ALI ", library: lib, results: found)
        #expect(matches.inLibrary.map(\.name) == ["Alien"])
        // Amélie and Alien are in the library, so only Aliens is left.
        #expect(matches.elsewhere.map(\.title) == ["Aliens"])
    }

    @Test func accentsAndCaseDoNotMatter() throws {
        let matches = SearchMatches(query: "ame", library: try library([("Amélie", 2001)]), results: [])
        #expect(matches.inLibrary.map(\.name) == ["Amélie"])
    }

    @Test func sameTitleAnotherYearIsNotTheLibraryOne() throws {
        let matches = SearchMatches(query: "dune", library: try library([("Dune", 2021)]),
                                    results: try results([("Dune", 1984)]))
        #expect(matches.elsewhere.map(\.year) == [1984])
    }

    @Test func emptyQueryMatchesNothingInTheLibrary() throws {
        let matches = SearchMatches(query: " ", library: try library([("Heat", 1995)]), results: [])
        #expect(matches.inLibrary.isEmpty)
    }

    @Test(arguments: ["", " \n ", String(repeating: "x", count: 121), String(repeating: "🎬", count: 61)])
    func emptyOrOverlongSearchStaysLocal(_ query: String) async throws {
        let fake = FakeTransport([])
        let response = try await ChurnClient(baseURL: URL(string: "https://churn.example.net")!, token: "t",
                                             transport: fake).search(query)
        #expect(response.results.isEmpty)
        #expect(fake.requests.isEmpty)
    }

    @Test(arguments: ["M", "9", String(repeating: "🎬", count: 60)])
    func searchesThroughTheServerLimit(_ title: String) async throws {
        let fake = FakeTransport([ok(#"{"query":"\#(title)","results":[],"services":[]}"#)])
        let client = ChurnClient(baseURL: URL(string: "https://churn.example.net")!, transport: fake)
        let response = try await client.search(" \(title) ")
        let url = try #require(fake.requests.first?.url)
        #expect(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems == [URLQueryItem(name: "q", value: title)])
        #expect(response.query == title)
    }

    @Test func searchAsksChurnWithTheTrimmedQuery() async throws {
        let fake = FakeTransport([ok(#"{"query":"heat","searchedAt":"x","results":[],"services":[{"id":"radarr","state":"ok","count":0}]}"#)])
        let response = try await ChurnClient(baseURL: URL(string: "https://churn.example.net")!, token: "t",
                                             transport: fake).search(" heat ")
        let url = try #require(fake.requests.first?.url)
        #expect(url.absoluteString == "https://churn.example.net/api/v1/search?q=heat")
        #expect(response.services.first?.state == "ok")
    }
}

@Suite struct People {
    let base = URL(string: "https://churn.example.net")!
    func person(_ id: String, _ token: String = UUID().uuidString) -> PairedPerson {
        PairedPerson(userId: id, name: id.capitalized, token: token)
    }

    @Test func theOnlyPersonIsWatchingWithoutBeingChosen() {
        let home = Household(baseURL: base, people: [person("ann")])
        #expect(home.current?.userId == "ann")
    }

    @Test func withSeveralNobodyIsWatchingUntilChosen() {
        var home = Household(baseURL: base, people: [person("ann"), person("ben")])
        #expect(home.current == nil)
        home.choose("ben")
        #expect(home.current?.userId == "ben")
        home.choose("nobody")
        #expect(home.current?.userId == "ben")
    }

    @Test func pairingAgainReplacesTheOldTokenAndChoosesThem() {
        var home = Household(baseURL: base, people: [person("ann", "old"), person("ben")], currentId: "ben")
        home.add(person("ann", "new"))
        #expect(home.people.filter { $0.userId == "ann" }.map(\.token) == ["new"])
        #expect(home.current?.userId == "ann")
    }

    @Test func removingWhoIsWatchingAsksAgain() {
        var home = Household(baseURL: base, people: [person("ann"), person("ben"), person("cy")], currentId: "ann")
        home.remove("ann")
        #expect(home.people.map(\.userId) == ["ben", "cy"])
        #expect(home.current == nil)
    }

    @Test func anOldUnnamedPairingIsNamedFromTheSession() throws {
        var home = Household(baseURL: base, people: [PairedPerson(userId: "", name: "", token: "tok")])
        let user = try decode(#"{"id":"u1","name":"Ann","isAdmin":false}"#, as: AuthUser.self)
        home.identify(token: "tok", as: user)
        #expect(home.people == [PairedPerson(userId: "u1", name: "Ann", token: "tok")])
        #expect(home.current?.name == "Ann")
    }

    @Test func savesAndLoads() throws {
        let home = Household(baseURL: base, people: [person("ann"), person("ben")], currentId: "ben")
        let copy = try JSONDecoder().decode(Household.self, from: JSONEncoder().encode(home))
        #expect(copy == home)
    }
}

@Suite struct Requesting {
    let base = URL(string: "https://churn.example.net")!

    @Test func aMovieIsAskedForByItsTMDBId() async throws {
        let movie: SearchResult = try decode(#"{"key":"m","kind":"movie","title":"Heat","tmdbId":949,"inLibrary":false}"#)
        #expect(movie.canRequest)
        let fake = FakeTransport([ok(#"{"status":"added","service":"radarr","title":"Heat","searching":true}"#)])
        let result = try await ChurnClient(baseURL: base, token: "t", transport: fake).requestTitle(movie)
        #expect(result.status == .added)
        let sent = try #require(fake.requests.first)
        #expect(sent.httpMethod == "POST")
        #expect(sent.url?.absoluteString == "https://churn.example.net/api/v1/requests")
        let body = try #require(sent.httpBody)
        #expect(try JSONSerialization.jsonObject(with: body) as? [String: AnyHashable] == ["kind": "movie", "tmdbId": 949])
    }

    @Test func aShowIsAskedForByItsTVDBId() async throws {
        let show: SearchResult = try decode(#"{"key":"s","kind":"series","title":"Bluey","tvdbId":353546,"inLibrary":false}"#)
        let fake = FakeTransport([ok(#"{"status":"already_exists","service":"sonarr","title":"Bluey"}"#)])
        let result = try await ChurnClient(baseURL: base, token: "t", transport: fake).requestTitle(show)
        #expect(result.status == .alreadyExists)
        let body = try #require(fake.requests.first?.httpBody)
        #expect(try JSONSerialization.jsonObject(with: body) as? [String: AnyHashable] == ["kind": "series", "tvdbId": 353546])
    }

    @Test(arguments: [
        #"{"key":"a","kind":"movie","title":"x","tmdbId":1,"inLibrary":true}"#,   // already asked for
        #"{"key":"b","kind":"movie","title":"x","tmdbId":1,"inLibrary":null}"#,   // couldn't check
        #"{"key":"c","kind":"movie","title":"x","tvdbId":1,"inLibrary":false}"#,  // movie without a TMDB id
        #"{"key":"d","kind":"series","title":"x","tmdbId":1,"inLibrary":false}"#, // show without a TVDB id
    ])
    func onlyNewTitlesWithTheRightIdCanBeRequested(_ json: String) throws {
        #expect(try decode(json, as: SearchResult.self).canRequest == false)
    }
}
