import ChurnAPI
import Foundation
import Testing

@Suite struct HomeCaching {
    let cache = HomeCache(folder: FileManager.default.temporaryDirectory
        .appending(path: "HomeCacheTests-\(UUID().uuidString)", directoryHint: .isDirectory))

    func snapshot() throws -> HomeSnapshot {
        let library = try JSONDecoder().decode([LibraryItem].self, from: Data("""
        [{"id":"m1","name":"A Beautiful Mind","type":"Movie","year":2001},
         {"id":"s1","name":"South Park","type":"Series"}]
        """.utf8))
        let watching = try JSONDecoder().decode([ContinueWatchingItem].self, from: Data("""
        [{"id":"e4","kind":"episode","title":"South Park","episodeTitle":"Guinea Pig on a Stick",
          "seasonNumber":29,"episodeNumber":4,"seriesId":"s1","positionTicks":2100000000,"playedPercentage":16}]
        """.utf8))
        return HomeSnapshot(library: library, continueWatching: watching)
    }

    @Test func savesAndLoadsEachPersonApart() throws {
        defer { cache.clear() }
        #expect(cache.load(for: "ann") == nil)
        let saved = try snapshot()
        try cache.save(saved, for: "ann")
        #expect(cache.load(for: "ann") == saved)
        #expect(cache.load(for: "bob") == nil)

        cache.remove(for: "ann")
        #expect(cache.load(for: "ann") == nil)
    }

    @Test func clearForgetsEveryone() throws {
        defer { cache.clear() }
        try cache.save(try snapshot(), for: "ann")
        try cache.save(try snapshot(), for: "bob")
        cache.clear()
        #expect(cache.load(for: "ann") == nil && cache.load(for: "bob") == nil)
    }

    @Test func aDamagedOrOlderFileIsIgnored() throws {
        defer { cache.clear() }
        try FileManager.default.createDirectory(at: cache.folder, withIntermediateDirectories: true)
        try Data("not json".utf8).write(to: cache.file(for: "ann"))
        #expect(cache.load(for: "ann") == nil)
        try Data(#"{"version":0,"library":[],"continueWatching":[]}"#.utf8).write(to: cache.file(for: "ann"))
        #expect(cache.load(for: "ann") == nil)
    }

    @Test func fileNamesStayInTheFolder() {
        #expect(cache.file(for: "../../etc/passwd").deletingLastPathComponent() == cache.folder)
        #expect(cache.file(for: "").lastPathComponent == "unknown.json")
    }
}
