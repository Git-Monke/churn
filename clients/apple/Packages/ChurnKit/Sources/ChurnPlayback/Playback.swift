import ChurnAPI
import Foundation

/// Where playback starts. Lessons from the spike: seek to the resume point
/// *before* `play()`, or the player starts at 0 and the jump counts as a stall.
public enum StartPosition {
    /// Positions this close to either end start from the beginning instead:
    /// a few seconds in is not worth resuming, and the last stretch is credits.
    public static let minimumResume = 30.0
    public static let endMargin = 0.95

    /// `requested` nil means "resume if there is somewhere to resume";
    /// 0 means "play from the beginning".
    public static func seconds(requested: Double?, saved positionTicks: Int?, runtimeTicks: Int?) -> Double {
        if let requested { return max(0, requested) }
        guard let positionTicks, positionTicks > 0 else { return 0 }
        let position = Ticks.seconds(positionTicks)
        guard position >= minimumResume else { return 0 }
        if let runtimeTicks, runtimeTicks > 0, position >= Ticks.seconds(runtimeTicks) * endMargin { return 0 }
        return position
    }
}

/// The skip button to show at a moment of playback, if any.
public struct SkipAction: Equatable, Sendable {
    public enum Kind: Sendable { case intro, recap, credits }
    public let kind: Kind
    /// Where the button jumps to, in seconds.
    public let target: Double

    public var title: String {
        switch kind {
        case .intro: String(localized: "Skip Intro", bundle: .module)
        case .recap: String(localized: "Skip Recap", bundle: .module)
        case .credits: String(localized: "Skip Credits", bundle: .module)
        }
    }

    public static func at(_ seconds: Double, in segments: Segments?) -> SkipAction? {
        guard let segments else { return nil }
        let candidates: [(Kind, SegmentRange?)] = [(.recap, segments.recap), (.intro, segments.intro), (.credits, segments.outro)]
        for (kind, range) in candidates {
            // Hide the button in the last half second, where the jump would do nothing.
            if let range, range.contains(seconds), range.endSec - seconds > 0.5 {
                return SkipAction(kind: kind, target: range.endSec)
            }
        }
        return nil
    }
}

/// When to offer the next episode: as the credits start, if Churn marked
/// them, otherwise shortly before the end. Nothing for a movie, the last
/// episode, or anything too short to have credits.
public enum NextUp {
    /// How long the offer counts down before the next episode starts.
    public static let countdown = 10.0
    /// Without marked credits, how long before the end to offer it.
    public static let beforeEnd = 20.0

    public static func offerAt(runtimeTicks: Int?, segments: Segments?, next: NextEpisode?) -> Double? {
        guard next != nil, let runtimeTicks else { return nil }
        let runtime = Ticks.seconds(runtimeTicks)
        guard runtime > 120 else { return nil }
        // Credits marked in the first half are a mistake; ones at the very end leave no time.
        if let outro = segments?.outro, outro.startSec >= runtime / 2, outro.startSec < runtime - 1 {
            return outro.startSec
        }
        return runtime - beforeEnd
    }
}

/// Sends a playback report to Churn. The app passes `ChurnClient.report`.
public typealias ReportSender = @Sendable (PlaybackReport.Kind, PlaybackReport) async throws -> Void

/// Decides when to tell Churn about playback, so Continue watching is right on
/// every device: "start" once the resume seek has landed, "progress" every
/// 10 seconds and at once on pause and seek, and "stop" exactly once.
///
/// It is told what happened and the current time; it never reads a clock, so
/// tests drive it directly.
public actor PlaybackReporter {
    public static let interval = 10.0

    private let send: ReportSender
    private let playSessionId: String?
    private let mediaSourceId: String?
    private let playbackMethod: String
    private var started = false
    private var stopped = false
    private var lastSent: Double?

    public init(item: PlaybackItem, send: @escaping ReportSender) {
        self.send = send
        playSessionId = item.playSessionId
        mediaSourceId = item.mediaSourceId
        playbackMethod = item.playbackMethod.rawValue
    }

    public init(playSessionId: String?, mediaSourceId: String?, playbackMethod: String, send: @escaping ReportSender) {
        self.send = send
        self.playSessionId = playSessionId
        self.mediaSourceId = mediaSourceId
        self.playbackMethod = playbackMethod
    }

    /// Playback is under way at its starting position.
    public func start(position: Double, now: Double) async {
        guard !started, !stopped else { return }
        started = true
        await deliver(.start, position: position, paused: false, now: now)
    }

    /// Called often (every second or so) while playing; sends at most one
    /// progress report per interval.
    public func tick(position: Double, paused: Bool, now: Double) async {
        guard started, !stopped else { return }
        if let lastSent, now - lastSent < Self.interval { return }
        await deliver(.progress, position: position, paused: paused, now: now)
    }

    /// Something the server should know about at once: a pause, resume or seek.
    public func changed(position: Double, paused: Bool, now: Double) async {
        guard started, !stopped else { return }
        await deliver(.progress, position: position, paused: paused, now: now)
    }

    /// The viewer left the player, it reached the end, or the app went away.
    public func stop(position: Double, now: Double) async {
        guard started, !stopped else { return }
        stopped = true
        await deliver(.stop, position: position, paused: true, now: now)
    }

    private func deliver(_ kind: PlaybackReport.Kind, position: Double, paused: Bool, now: Double) async {
        lastSent = now
        let report = PlaybackReport(positionTicks: Ticks.ticks(max(0, position)), playSessionId: playSessionId,
                                    mediaSourceId: mediaSourceId, isPaused: paused, playbackMethod: playbackMethod)
        // A lost report is not worth interrupting playback for; the next one
        // carries the position anyway.
        try? await send(kind, report)
    }
}

/// A chapter mark in the player's info panel. Made from the segments Churn
/// knows about (cold open, recap, intro, the episode or movie, credits) or,
/// when there are none, from the file's own chapters.
public struct ChapterMark: Equatable, Sendable {
    public enum Kind: Sendable { case opening, recap, intro, main, credits, chapter }
    public let kind: Kind
    /// Seconds from the start.
    public let start: Double
    /// Seconds from the start; the next mark's start, or the end.
    public let end: Double
    /// For `.main`, the episode's or movie's name; for `.chapter`, the
    /// chapter's own title, if it has a real one; otherwise nil.
    public let name: String?
    /// For `.chapter`, its position, counting from 1.
    public let number: Int?

    public var title: String {
        switch kind {
        case .opening: String(localized: "Opening", bundle: .module)
        case .recap: String(localized: "Recap", bundle: .module)
        case .intro: String(localized: "Intro", bundle: .module)
        case .main: name ?? String(localized: "Main Feature", bundle: .module)
        case .credits: String(localized: "Credits", bundle: .module)
        case .chapter: name ?? String(localized: "Chapter \(number ?? 1)", bundle: .module)
        }
    }

    /// Moments to take this mark's picture at, best first. A file chapter
    /// often opens on a fade or a black scene change, so its picture comes from
    /// a third of the way in, then the middle, then two thirds; the caller
    /// moves on when a picture is nearly black. Segments are short and named,
    /// so theirs comes from a moment in, past any fade from black.
    public var stillTimes: [Double] {
        let length = end - start
        guard length > 0 else { return [start] }
        switch kind {
        case .chapter:
            return [1.0 / 3, 1.0 / 2, 2.0 / 3].map { start + length * $0 }
        default:
            return [start + min(5, length / 2)]
        }
    }

    /// Segment marks when there are any (they say what each part is), else the
    /// file's chapters. None when neither gives at least two marks: a single
    /// chapter spanning the whole thing tells the viewer nothing.
    public static func marks(segments: Segments?, chapters: [PlaybackChapter]?,
                             runtimeTicks: Int?, name: String?) -> [ChapterMark] {
        let fromSegments = marks(segments: segments, runtimeTicks: runtimeTicks, name: name)
        return fromSegments.isEmpty ? marks(chapters: chapters, runtimeTicks: runtimeTicks) : fromSegments
    }

    /// The file's chapters, in order, a second or more apart and inside the
    /// runtime. The first starts at 0 when it is within a second of it.
    /// Generic titles ("Chapter 3", "Chapter 03") are replaced by our own
    /// numbering, which matches the order shown.
    public static func marks(chapters: [PlaybackChapter]?, runtimeTicks: Int?) -> [ChapterMark] {
        guard let chapters, let runtimeTicks, runtimeTicks > 0 else { return [] }
        let runtime = Ticks.seconds(runtimeTicks)
        var kept: [(start: Double, name: String?)] = []
        for chapter in chapters.sorted(by: { $0.startTicks < $1.startTicks }) {
            let start = Ticks.seconds(chapter.startTicks)
            guard start >= 0, start < runtime - 1 else { continue }
            if let last = kept.last, start - last.start < 1 { continue }
            kept.append((start, realTitle(chapter.name)))
        }
        guard kept.count >= 2 else { return [] }
        if kept[0].start < 1 { kept[0].start = 0 }
        return kept.enumerated().map { index, chapter in
            let end = index + 1 < kept.count ? kept[index + 1].start : runtime
            return ChapterMark(kind: .chapter, start: chapter.start, end: end, name: chapter.name, number: index + 1)
        }
    }

    private static func realTitle(_ name: String?) -> String? {
        guard let name = name?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else { return nil }
        let generic = name.range(of: #"^chapter\s*\d+$"#, options: [.regularExpression, .caseInsensitive]) != nil
        return generic ? nil : name
    }

    /// Marks in order, or none when there are no segments: a single chapter
    /// spanning the whole thing tells the viewer nothing.
    public static func marks(segments: Segments?, runtimeTicks: Int?, name: String?) -> [ChapterMark] {
        guard let segments, let runtimeTicks, runtimeTicks > 0 else { return [] }
        let runtime = Ticks.seconds(runtimeTicks)
        // Ignore anything out of range or backwards, as the skip button does.
        func usable(_ range: SegmentRange?) -> SegmentRange? {
            guard let range, range.startSec >= 0, range.endSec > range.startSec, range.startSec < runtime else { return nil }
            return SegmentRange(startSec: range.startSec, endSec: min(range.endSec, runtime))
        }
        var points: [(Double, Kind)] = []
        let recap = usable(segments.recap), intro = usable(segments.intro)
        // Credits in the first half are a mistake, as for the next-episode offer.
        let outro = usable(segments.outro).flatMap { $0.startSec >= runtime / 2 ? $0 : nil }
        if let recap { points.append((recap.startSec, .recap)) }
        if let intro { points.append((intro.startSec, .intro)) }
        let lead = [recap, intro].compactMap { $0 }
        if let afterLead = lead.map(\.endSec).max() { points.append((afterLead, .main)) }
        if let outro { points.append((outro.startSec, .credits)) }
        guard !points.isEmpty else { return [] }
        let first = points.map(\.0).min() ?? 0
        if first >= 1 { points.append((0, lead.isEmpty ? .main : .opening)) }
        if !points.contains(where: { $0.1 == .main }) { points.append((0, .main)) }
        // Sorted, and nothing shorter than a second (two marks at the same moment).
        points.sort { $0.0 < $1.0 }
        var kept: [(Double, Kind)] = []
        for point in points where point.0 < runtime - 1 {
            if let last = kept.last, point.0 - last.0 < 1 { kept[kept.count - 1] = point } else { kept.append(point) }
        }
        return kept.enumerated().map { index, point in
            let end = index + 1 < kept.count ? kept[index + 1].0 : runtime
            return ChapterMark(kind: point.1, start: point.0, end: end, name: point.1 == .main ? name : nil,
                               number: nil)
        }
    }
}
