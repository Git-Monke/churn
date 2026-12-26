import ChurnAPI
@testable import ChurnPlayback
import Foundation
import Testing

@Suite struct FileChapters {
    let runtime = Ticks.ticks(8112)   // A Beautiful Mind, 2h15m

    func chapter(_ seconds: Double, _ name: String? = nil) -> PlaybackChapter {
        PlaybackChapter(startTicks: Ticks.ticks(seconds), name: name)
    }

    @Test func untitledChaptersAreNumberedInOrder() {
        // The first real mark is 43 ms in, as in the file that prompted this.
        let marks = ChapterMark.marks(chapters: [chapter(540.3), chapter(0.043), chapter(82.25)],
                                      runtimeTicks: runtime)
        #expect(marks.map(\.kind) == [.chapter, .chapter, .chapter])
        #expect(marks.map(\.start) == [0, 82.25, 540.3])
        #expect(marks.map(\.end) == [82.25, 540.3, 8112])
        #expect(marks.map(\.title) == ["Chapter 1", "Chapter 2", "Chapter 3"])
    }

    @Test func chapterPicturesComeFromInsideTheChapter() {
        // Chapter 1 opens on the studio logo's fade; 5 s in was black.
        let marks = ChapterMark.marks(chapters: [chapter(0), chapter(90)], runtimeTicks: runtime)
        #expect(marks[0].stillTimes == [30, 45, 60])
        let third: Double = 90 + 8022.0 / 3
        #expect(marks[1].stillTimes.first == third)
    }

    @Test func segmentPicturesStayNearTheirStart() {
        let intro = ChapterMark(kind: .intro, start: 60, end: 90, name: nil, number: nil)
        #expect(intro.stillTimes == [65])
        let blip = ChapterMark(kind: .recap, start: 10, end: 14, name: nil, number: nil)
        #expect(blip.stillTimes == [12])
    }

    @Test func realTitlesKeptGenericOnesRenumbered() {
        let marks = ChapterMark.marks(chapters: [chapter(0, "Chapter 01"), chapter(600, " Princeton "),
                                                 chapter(1200, "chapter 7")], runtimeTicks: runtime)
        #expect(marks.map(\.title) == ["Chapter 1", "Princeton", "Chapter 3"])
    }

    @Test func dropsDuplicatesAndMarksOutsideTheRuntime() {
        let marks = ChapterMark.marks(chapters: [chapter(0), chapter(0.5), chapter(300), chapter(8111.5),
                                                 chapter(9000)], runtimeTicks: runtime)
        #expect(marks.map(\.start) == [0, 300])
    }

    @Test func fewerThanTwoGiveNothing() {
        #expect(ChapterMark.marks(chapters: nil, runtimeTicks: runtime).isEmpty)
        #expect(ChapterMark.marks(chapters: [chapter(0)], runtimeTicks: runtime).isEmpty)
        #expect(ChapterMark.marks(chapters: [chapter(0), chapter(60)], runtimeTicks: nil).isEmpty)
    }

    @Test func segmentsWinOverFileChapters() {
        let episode = Ticks.ticks(1320)
        let segments = Segments(intro: .init(startSec: 95, endSec: 125))
        let chapters = [chapter(0), chapter(600)]
        let withSegments = ChapterMark.marks(segments: segments, chapters: chapters, runtimeTicks: episode, name: "E")
        #expect(withSegments.map(\.kind) == [.opening, .intro, .main])
        let without = ChapterMark.marks(segments: nil, chapters: chapters, runtimeTicks: episode, name: "E")
        #expect(without.map(\.kind) == [.chapter, .chapter])
    }

    @Test func decodesChaptersAndToleratesTheirAbsence() throws {
        func item(_ extra: String) throws -> PlaybackItem {
            try JSONDecoder().decode(PlaybackItem.self, from: Data("""
            {"id":"m1","name":"A Beautiful Mind","type":"Movie","streamUrl":"/s","playbackMethod":"direct",
             "quality":"max","subtitles":[]\(extra)}
            """.utf8))
        }
        #expect(try item("").chapters == nil)
        let decoded = try item(#","chapters":[{"startTicks":0},{"startTicks":822500000,"name":"Princeton"}]"#)
        #expect(decoded.chapters == [PlaybackChapter(startTicks: 0), PlaybackChapter(startTicks: 822_500_000, name: "Princeton")])
    }
}
