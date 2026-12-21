import ChurnAPI
import Foundation
import Testing

private func decode<T: Decodable>(_ json: String, as _: T.Type = T.self) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
}

private let findingBase = URL(string: "https://churn.example.net")!

@Suite struct Finding {
    @Test func aDownloadIsFoundByTheIdItsServiceUses() throws {
        let activity: ActivityResponse = try decode(#"""
        {"items":[
          {"key":"a","kind":"movie","title":"Heat","tmdbId":949,"status":"downloading","progress":42.5,"timeLeft":"00:10:00"},
          {"key":"b","kind":"series","title":"Bluey","tvdbId":353546,"tmdbId":82728,"status":"queued","progress":0}
        ]}
        """#)
        let downloads = Downloads(activity.items)
        let heat: SearchResult = try decode(#"{"key":"m","kind":"movie","title":"Heat","tmdbId":949,"inLibrary":true}"#)
        let bluey: SearchResult = try decode(#"{"key":"s","kind":"series","title":"Bluey","tvdbId":353546,"inLibrary":true}"#)
        // A show is matched by TVDB id, never by a movie's TMDB id that happens to be equal.
        let other: SearchResult = try decode(#"{"key":"x","kind":"movie","title":"x","tmdbId":82728,"inLibrary":true}"#)
        #expect(downloads.download(for: heat)?.progress == 42.5)
        #expect(downloads.download(for: bluey)?.status == .queued)
        #expect(downloads.download(for: other) == nil)
    }

    @Test func aDiscoverTitleTheHouseholdHasLinksToItsCopy() throws {
        let library: [LibraryItem] = try decode(#"""
        [{"id":"j1","name":"Heat","type":"Movie","tmdbId":949},{"id":"j2","name":"Bluey","type":"Series","tvdbId":353546}]
        """#)
        let heat: SearchResult = try decode(#"{"key":"m","kind":"movie","title":"Heat","tmdbId":949,"inLibrary":true}"#)
        let bluey: SearchResult = try decode(#"{"key":"s","kind":"series","title":"Bluey","tvdbId":353546,"inLibrary":true}"#)
        let new: SearchResult = try decode(#"{"key":"n","kind":"movie","title":"Ronin","tmdbId":8195,"inLibrary":false}"#)
        #expect(library.item(for: heat)?.id == "j1")
        #expect(library.item(for: bluey)?.id == "j2")
        #expect(library.item(for: new) == nil)
    }

    @Test func discoverAndLearnDecode() throws {
        let discover: DiscoverResponse = try decode(#"""
        {"state":"ok","rows":[{"id":"trending","title":"Trending","results":[{"key":"m","kind":"movie","title":"Heat","tmdbId":949,"inLibrary":false,"genres":["Crime"]}]}]}
        """#)
        #expect(discover.rows.first?.results.first?.genres == ["Crime"])
        let learn: LearnResponse = try decode(#"""
        {"state":"no_key","interests":{"set":false,"topics":[],"unmatched":[]},"rows":[],"subjects":[{"id":"space","label":"Space"}]}
        """#)
        #expect(learn.subjects.map(\.label) == ["Space"])
    }

    @Test func notInterestedAndFavouriteSendWhatChurnWants() async throws {
        let movie: SearchResult = try decode(#"""
        {"key":"m","kind":"movie","title":"Heat","year":1995,"tmdbId":949,"inLibrary":false,"genres":["Crime"],"imageUrl":"/api/search/images/radarr?url=x"}
        """#)
        let fake = FakeTransport([ok("{}"), ok(#"{"favorites":[]}"#)])
        let client = ChurnClient(baseURL: findingBase, token: "t", transport: fake)
        try await client.hide(movie)
        try await client.favourite(movie)
        let hide = try #require(fake.requests.first), fav = try #require(fake.requests.last)
        #expect(hide.httpMethod == "POST")
        #expect(hide.url?.path == "/api/v1/recommendations/hidden")
        #expect(try JSONSerialization.jsonObject(with: hide.httpBody!) as? [String: AnyHashable]
                == ["tmdbId": 949, "title": "Heat", "year": 1995])
        #expect(fav.httpMethod == "PUT")
        #expect(fav.url?.path == "/api/v1/recommendations/favorites/949")
    }
}
