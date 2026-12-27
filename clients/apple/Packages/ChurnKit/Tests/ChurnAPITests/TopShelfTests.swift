import ChurnAPI
import Foundation
import Testing

@Suite struct TopShelf {
    func items(_ json: String) throws -> [ContinueWatchingItem] {
        try JSONDecoder().decode([ContinueWatchingItem].self, from: Data(json.utf8))
    }

    let mixed = """
    [
      {"id":"m1","kind":"movie","title":"A Beautiful Mind","positionTicks":36000000000,
       "runtimeTicks":81000000000,"playedPercentage":44.4},
      {"id":"e1","kind":"episode","title":"Severance","episodeTitle":"Good News About Hell",
       "seasonNumber":1,"episodeNumber":1,"seriesId":"s1","positionTicks":0,"playedPercentage":0,"upNext":true},
      {"id":"e2","kind":"episode","title":"Slow Horses","seasonNumber":2,"episodeNumber":3,
       "seriesId":"s2","positionTicks":1200,"playedPercentage":250}
    ]
    """

    @Test func splitsLikeHome() throws {
        let snapshot = TopShelfSnapshot(try items(mixed)) { "S\($0), E\($1)" }
        #expect(snapshot.inProgress.map(\.id) == ["m1", "e2"])
        #expect(snapshot.upNext.map(\.id) == ["e1"])
    }

    // Jellyfin episodes have a still (Primary) but no backdrop; asking for an
    // episode's backdrop left the Continue Watching cards blank.
    @Test func wideArtworkIsAnEpisodesStillOrAMoviesBackdrop() throws {
        let kinds = try items(mixed).map(\.wideImageKind)
        #expect(kinds == [.backdrop, .primary, .primary])
    }

    @Test func episodesOpenTheirShowAndShowTheirStill() throws {
        let snapshot = TopShelfSnapshot(try items(mixed)) { "S\($0), E\($1)" }
        let next = try #require(snapshot.upNext.first)
        #expect(next.pageId == "s1")
        #expect(next.imageKind == "Primary")
        #expect(next.subtitle == "S1, E1 · Good News About Hell")
        #expect(next.progress == nil)   // not started
        let movie = try #require(snapshot.inProgress.first)
        #expect(movie.pageId == "m1")
        #expect(movie.imageKind == "Backdrop")
        #expect(movie.subtitle == nil)
        #expect(abs((movie.progress ?? 0) - 0.444) < 0.0001)
    }

    @Test func progressStaysBetweenZeroAndOne() throws {
        let snapshot = TopShelfSnapshot(try items(mixed)) { "S\($0), E\($1)" }
        #expect(snapshot.inProgress.last?.progress == 1)
        #expect(snapshot.inProgress.last?.subtitle == "S2, E3")   // no episode title
    }

    @Test func rowsAreCapped() throws {
        let many = (0..<25).map { #"{"id":"m\#($0)","kind":"movie","title":"T","positionTicks":5,"playedPercentage":10}"# }
        let snapshot = TopShelfSnapshot(try items("[\(many.joined(separator: ","))]")) { "\($0)\($1)" }
        #expect(snapshot.inProgress.count == TopShelfSnapshot.rowLimit)
    }

    @Test(arguments: [DeepLink.play(itemId: "abc123"), .title(itemId: "f00d-42")])
    func deepLinksRoundTrip(_ link: DeepLink) {
        #expect(DeepLink(url: link.url) == link)
        #expect(link.url.scheme == "churn")
    }

    @Test(arguments: ["https://play/abc", "churn://play/", "churn://delete/abc", "churn://play/a/b"])
    func otherLinksAreRefused(_ text: String) {
        #expect(DeepLink(url: URL(string: text)!) == nil)
    }

    @Test func storeSavesLoadsAndPrunesArtwork() throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "TopShelfTests-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = TopShelfStore(folder: folder)
        #expect(store.load() == .empty)

        let first = TopShelfSnapshot(try items(mixed)) { "S\($0), E\($1)" }
        try store.save(first)
        for entry in first.entries { try store.saveImage(Data([1, 2, 3]), for: entry) }
        #expect(store.load() == first)
        #expect(first.entries.allSatisfy(store.hasImage))

        // The movie is finished: its artwork goes, the rest stays.
        let second = TopShelfSnapshot(inProgress: Array(first.inProgress.dropFirst()), upNext: first.upNext)
        try store.save(second)
        #expect(!store.hasImage(for: first.inProgress[0]))
        #expect(second.entries.allSatisfy(store.hasImage))

        store.clear()
        #expect(store.load() == .empty)
    }

    @Test func onItsWayIsSavedAlongsideAndNilRemovesIt() throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "TopShelfTests-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = TopShelfStore(folder: folder)
        #expect(store.loadOnItsWay() == nil)

        let moving = OnItsWaySummary(items: [
            .init(key: "movie:1", title: "Dune", stage: .downloading, progress: 0.4,
                  finishes: Date(timeIntervalSinceReferenceDate: 800_000_000),
                  started: Date(timeIntervalSinceReferenceDate: 799_990_000)),
        ], more: 2)
        try store.saveOnItsWay(moving)
        #expect(store.loadOnItsWay() == moving)
        // Saving the shelf leaves it alone.
        try store.save(.empty)
        #expect(store.loadOnItsWay() == moving)

        try store.saveOnItsWay(nil)
        #expect(store.loadOnItsWay() == nil)

        try store.saveOnItsWay(moving)
        store.clear()
        #expect(store.loadOnItsWay() == nil)
    }

    @Test func artworkFileNamesStayInTheFolder() throws {
        let store = TopShelfStore(folder: URL(filePath: "/tmp/shelf"))
        let sneaky = TopShelfSnapshot.Entry(id: "x", title: "x", subtitle: nil, progress: nil, pageId: "x",
                                            imageItemId: "../../etc", imageKind: "Primary")
        #expect(store.imageFile(for: sneaky).deletingLastPathComponent().path == "/tmp/shelf")
    }
}
