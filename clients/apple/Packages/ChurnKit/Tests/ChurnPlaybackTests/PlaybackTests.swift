import ChurnAPI
import Synchronization
import Testing
@testable import ChurnPlayback

@Suite struct StartPositions {
    let runtime = Ticks.ticks(1335)

    @Test func resumesFromTheSavedPosition() {
        #expect(StartPosition.seconds(requested: nil, saved: Ticks.ticks(198.5), runtimeTicks: runtime) == 198.5)
    }

    @Test func fromTheBeginningWhenAsked() {
        #expect(StartPosition.seconds(requested: 0, saved: Ticks.ticks(198.5), runtimeTicks: runtime) == 0)
    }

    @Test(arguments: [nil, 0, 12.0, 1300.0])
    func startsOverNearEitherEnd(_ saved: Double?) {
        #expect(StartPosition.seconds(requested: nil, saved: saved.map(Ticks.ticks), runtimeTicks: runtime) == 0)
    }
}

@Suite struct SkipButtons {
    let segments = Segments(intro: SegmentRange(startSec: 0.99, endSec: 29.306),
                            outro: SegmentRange(startSec: 1298, endSec: 1335.001))

    @Test func introThenNothingThenCredits() {
        #expect(SkipAction.at(5, in: segments) == SkipAction(kind: .intro, target: 29.306))
        #expect(SkipAction.at(5, in: segments)?.title == "Skip Intro")
        #expect(SkipAction.at(600, in: segments) == nil)
        #expect(SkipAction.at(1300, in: segments)?.kind == .credits)
    }

    @Test func hiddenInTheLastHalfSecondAndWithoutSegments() {
        #expect(SkipAction.at(29.0, in: segments) == nil)
        #expect(SkipAction.at(5, in: nil) == nil)
    }
}

/// Collects the reports a reporter sends. One per test.
final class SentReports: Sendable {
    private let list = Mutex<[(PlaybackReport.Kind, PlaybackReport)]>([])
    var all: [(PlaybackReport.Kind, PlaybackReport)] { list.withLock { $0 } }
    var kinds: [PlaybackReport.Kind] { all.map(\.0) }
    var sender: ReportSender { { kind, report in self.list.withLock { $0.append((kind, report)) } } }
}

@Suite struct Reporting {
    func reporter(_ sent: SentReports) -> PlaybackReporter {
        PlaybackReporter(playSessionId: "s", mediaSourceId: "m", playbackMethod: "hls", send: sent.sender)
    }

    @Test func nothingBeforeStart() async {
        let sent = SentReports()
        let r = reporter(sent)
        await r.tick(position: 5, paused: false, now: 100)
        await r.changed(position: 5, paused: true, now: 101)
        await r.stop(position: 5, now: 102)
        #expect(sent.kinds.isEmpty)
    }

    @Test func startThenProgressEveryTenSecondsThenOneStop() async {
        let sent = SentReports()
        let r = reporter(sent)
        await r.start(position: 198, now: 0)
        for second in 1...25 { await r.tick(position: 198 + Double(second), paused: false, now: Double(second)) }
        await r.stop(position: 224, now: 26)
        await r.stop(position: 224, now: 27)
        await r.tick(position: 230, paused: false, now: 40)
        #expect(sent.kinds == [.start, .progress, .progress, .stop])
        #expect(sent.all.first?.1 == PlaybackReport(positionTicks: Ticks.ticks(198), playSessionId: "s",
                                                    mediaSourceId: "m", isPaused: false, playbackMethod: "hls"))
        #expect(sent.all.last?.1.isPaused == true)
    }

    @Test func pauseIsReportedAtOnceAndRestartsTheInterval() async {
        let sent = SentReports()
        let r = reporter(sent)
        await r.start(position: 0, now: 0)
        await r.changed(position: 4, paused: true, now: 4)
        await r.tick(position: 4, paused: true, now: 10)
        await r.tick(position: 4, paused: true, now: 14)
        #expect(sent.kinds == [.start, .progress, .progress])
        #expect(sent.all.dropFirst().first?.1.isPaused == true)
    }

    @Test func aFailedSendDoesNotStopLaterReports() async {
        let count = Mutex(0)
        let r = PlaybackReporter(playSessionId: nil, mediaSourceId: nil, playbackMethod: "direct") { _, _ in
            count.withLock { $0 += 1 }
            throw ChurnError.http(status: 502, code: nil, message: nil)
        }
        await r.start(position: 0, now: 0)
        await r.stop(position: 9, now: 9)
        #expect(count.withLock { $0 } == 2)
    }
}

@Suite struct NextEpisodeOffer {
    let next = NextEpisode(id: "e2", name: "Half Loop", seasonNumber: 1, episodeNumber: 2)
    let runtime = Ticks.ticks(1335)

    @Test func atTheCreditsWhenChurnMarkedThem() {
        let segments = Segments(outro: SegmentRange(startSec: 1298, endSec: 1335))
        #expect(NextUp.offerAt(runtimeTicks: runtime, segments: segments, next: next) == 1298)
    }

    @Test func shortlyBeforeTheEndOtherwise() {
        #expect(NextUp.offerAt(runtimeTicks: runtime, segments: nil, next: next) == 1315)
    }

    @Test(arguments: [100.0, 1334.5])
    func creditsInTheWrongPlaceAreIgnored(_ start: Double) {
        let segments = Segments(outro: SegmentRange(startSec: start, endSec: 1335))
        #expect(NextUp.offerAt(runtimeTicks: runtime, segments: segments, next: next) == 1315)
    }

    @Test func nothingWithoutANextEpisodeOrARuntime() {
        #expect(NextUp.offerAt(runtimeTicks: runtime, segments: nil, next: nil) == nil)
        #expect(NextUp.offerAt(runtimeTicks: nil, segments: nil, next: next) == nil)
        #expect(NextUp.offerAt(runtimeTicks: Ticks.ticks(90), segments: nil, next: next) == nil)
    }
}

@Suite struct Chapters {
    let runtime = Ticks.ticks(1320)   // 22 minutes

    func kinds(_ marks: [ChapterMark]) -> [ChapterMark.Kind] { marks.map(\.kind) }

    @Test func noSegmentsNoChapters() {
        #expect(ChapterMark.marks(segments: nil, runtimeTicks: runtime, name: "E").isEmpty)
        #expect(ChapterMark.marks(segments: Segments(), runtimeTicks: runtime, name: "E").isEmpty)
        #expect(ChapterMark.marks(segments: Segments(intro: .init(startSec: 0, endSec: 30)),
                                  runtimeTicks: nil, name: "E").isEmpty)
    }

    @Test func coldOpenIntroEpisodeCredits() {
        let segments = Segments(intro: .init(startSec: 95, endSec: 125), outro: .init(startSec: 1270, endSec: 1320))
        let marks = ChapterMark.marks(segments: segments, runtimeTicks: runtime, name: "Guinea Pig on a Stick")
        #expect(kinds(marks) == [.opening, .intro, .main, .credits])
        #expect(marks.map(\.start) == [0, 95, 125, 1270])
        #expect(marks.map(\.end) == [95, 125, 1270, 1320])
        #expect(marks[2].title == "Guinea Pig on a Stick")
    }

    @Test func introAtTheVeryStartHasNoOpening() {
        let segments = Segments(intro: .init(startSec: 0.4, endSec: 40))
        #expect(kinds(ChapterMark.marks(segments: segments, runtimeTicks: runtime, name: nil)) == [.intro, .main])
    }

    @Test func recapThenIntro() {
        let segments = Segments(intro: .init(startSec: 60, endSec: 90), recap: .init(startSec: 0, endSec: 60))
        let marks = ChapterMark.marks(segments: segments, runtimeTicks: runtime, name: nil)
        #expect(kinds(marks) == [.recap, .intro, .main])
        #expect(marks.last?.title == "Main Feature")
    }

    @Test func creditsOnly() {
        let segments = Segments(outro: .init(startSec: 1200, endSec: 1320))
        #expect(kinds(ChapterMark.marks(segments: segments, runtimeTicks: runtime, name: "M")) == [.main, .credits])
    }

    @Test func nonsenseIsIgnored() {
        // Credits in the first half, an intro past the end, a backwards recap.
        let segments = Segments(intro: .init(startSec: 2000, endSec: 2030), recap: .init(startSec: 50, endSec: 10),
                                outro: .init(startSec: 100, endSec: 200))
        #expect(ChapterMark.marks(segments: segments, runtimeTicks: runtime, name: nil).isEmpty)
    }
}
