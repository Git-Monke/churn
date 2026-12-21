import ChurnAPI
import Foundation

/// One caption: its text and when it shows, in seconds from the start.
public struct CaptionCue: Sendable, Equatable {
    public let start: Double
    public let end: Double
    public let text: String

    public init(start: Double, end: Double, text: String) {
        self.start = start
        self.end = end
        self.text = text
    }
}

/// Reads WebVTT, the caption format Churn serves for every text subtitle track.
/// Styling, positions and voice names are dropped: the apps draw plain text.
public enum WebVTT {
    public static func parse(_ text: String) -> [CaptionCue] {
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .components(separatedBy: "\n")
        var cues: [CaptionCue] = []
        var index = 0
        while index < lines.count {
            let line = lines[index]
            index += 1
            guard line.contains("-->"), let (start, end) = timing(line) else { continue }
            var body: [String] = []
            while index < lines.count, !lines[index].trimmingCharacters(in: .whitespaces).isEmpty {
                body.append(lines[index])
                index += 1
            }
            let text = clean(body.joined(separator: "\n"))
            if !text.isEmpty, end > start { cues.append(CaptionCue(start: start, end: end, text: text)) }
        }
        return cues.sorted { $0.start < $1.start }
    }

    /// `00:01:02.500 --> 00:01:04.000 line:90%` → (62.5, 64).
    static func timing(_ line: String) -> (Double, Double)? {
        let halves = line.components(separatedBy: "-->")
        guard halves.count == 2,
              let start = seconds(halves[0].trimmingCharacters(in: .whitespaces)),
              let endText = halves[1].trimmingCharacters(in: .whitespaces).split(separator: " ").first,
              let end = seconds(String(endText)) else { return nil }
        return (start, end)
    }

    /// `hh:mm:ss.ttt` or `mm:ss.ttt` (a comma is accepted for the fraction, as in SRT).
    static func seconds(_ text: String) -> Double? {
        let parts = text.replacingOccurrences(of: ",", with: ".").split(separator: ":")
        guard (2...3).contains(parts.count) else { return nil }
        var total = 0.0
        for part in parts {
            guard let value = Double(part), value >= 0 else { return nil }
            total = total * 60 + value
        }
        return total
    }

    /// Drops tags (`<i>`, `<c.yellow>`, `<v Ann>`, timestamps) and decodes the
    /// entities WebVTT allows.
    static func clean(_ text: String) -> String {
        var out = text.replacingOccurrences(of: "<[^>]*>", with: "", options: .regularExpression)
        for (entity, character) in [("&lt;", "<"), ("&gt;", ">"), ("&nbsp;", " "), ("&lrm;", "\u{200E}"),
                                    ("&rlm;", "\u{200F}"), ("&quot;", "\""), ("&#39;", "'"), ("&amp;", "&")] {
            out = out.replacingOccurrences(of: entity, with: character)
        }
        return out.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// A track's cues, looked up by playback time.
public struct CaptionTrack: Sendable {
    public let cues: [CaptionCue]

    public init(cues: [CaptionCue]) { self.cues = cues.sorted { $0.start < $1.start } }
    public init(webVTT: String) { self.init(cues: WebVTT.parse(webVTT)) }

    /// What shows at this moment; overlapping cues are stacked, earliest on top.
    public func text(at seconds: Double) -> String? {
        // The first cue that starts after `seconds`.
        var low = 0, high = cues.count
        while low < high {
            let mid = (low + high) / 2
            if cues[mid].start <= seconds { low = mid + 1 } else { high = mid }
        }
        var showing: [String] = []
        var index = low - 1
        // Cues are short; a few back covers any overlap.
        while index >= 0, low - index <= 20 {
            let cue = cues[index]
            if cue.end > seconds { showing.append(cue.text) }
            index -= 1
        }
        return showing.isEmpty ? nil : showing.reversed().joined(separator: "\n")
    }
}

/// Whether the viewer wants captions, and in which language. Kept on the
/// device, so the next title starts the way the last one was left.
public struct CaptionSettings: Codable, Sendable, Equatable {
    public var on: Bool
    /// The language of the track last chosen, as the track named it; nil
    /// means the device's own language.
    public var language: String?

    public init(on: Bool, language: String? = nil) {
        self.on = on
        self.language = language
    }
}

/// Saves `CaptionSettings` in a defaults suite (the app's own; a test's own),
/// and in iCloud when given it, so the choice follows the person to their
/// other devices. The iCloud copy is the latest choice on any device.
public struct CaptionStore {
    let defaults: UserDefaults
    let cloud: (any CloudValues)?
    static let key = "captions"

    public init(defaults: UserDefaults, cloud: (any CloudValues)? = nil) {
        self.defaults = defaults
        self.cloud = cloud
    }

    /// - Parameter systemAlwaysOn: the system's "Closed Captions + SDH" setting,
    ///   which decides until the viewer chooses in Churn.
    public func load(systemAlwaysOn: Bool = false) -> CaptionSettings {
        for data in [cloud?.data(forKey: Self.key), defaults.data(forKey: Self.key)].compactMap({ $0 }) {
            if let settings = try? JSONDecoder().decode(CaptionSettings.self, from: data) { return settings }
        }
        return CaptionSettings(on: systemAlwaysOn)
    }

    public func save(_ settings: CaptionSettings) {
        let data = try? JSONEncoder().encode(settings)
        defaults.set(data, forKey: Self.key)
        cloud?.set(data, forKey: Self.key)
    }
}

/// Which track to show.
public enum CaptionPick {
    /// The track in the wanted language, else the device's languages, else
    /// English, else the first. Forced tracks (only the foreign-language lines)
    /// come last, and among a language's tracks SDH/CC wins, since closed
    /// captions are what was asked for.
    public static func best<Track>(_ tracks: [Track], wanted: String?, preferredLanguages: [String],
                                   language: (Track) -> String?, title: (Track) -> String?) -> Track? {
        func lower(_ track: Track) -> String { (title(track) ?? "").lowercased() }
        let full = tracks.filter { !lower($0).contains("forced") }
        let pool = full.isEmpty ? tracks : full
        let order = ([wanted].compactMap { $0 } + preferredLanguages + ["en"]).compactMap(code)
        for want in order {
            let matches = pool.filter { language($0).flatMap(code) == want }
            if let captions = matches.first(where: { lower($0).contains("sdh") || lower($0).contains("cc") }) {
                return captions
            }
            if let first = matches.first { return first }
        }
        return pool.first
    }

    public static func best(_ tracks: [PlaybackSubtitle], wanted: String?,
                            preferredLanguages: [String]) -> PlaybackSubtitle? {
        best(tracks, wanted: wanted, preferredLanguages: preferredLanguages,
             language: \.language, title: \.title)
    }

    /// A two-letter language code from any tag Jellyfin or iOS uses: `eng`,
    /// `en-US`, or the older bibliographic codes such as `fre` and `ger`.
    public static func code(_ tag: String) -> String? {
        let base = tag.lowercased().split(whereSeparator: { $0 == "-" || $0 == "_" }).first.map(String.init) ?? ""
        if let mapped = bibliographic[base] { return mapped }
        guard !base.isEmpty, base != "und",
              let code = Locale.LanguageCode(base).identifier(.alpha2) else { return nil }
        return code
    }

    private static let bibliographic = [
        "fre": "fr", "ger": "de", "chi": "zh", "dut": "nl", "cze": "cs", "gre": "el", "per": "fa",
        "rum": "ro", "slo": "sk", "ice": "is", "arm": "hy", "baq": "eu", "bur": "my", "geo": "ka",
        "mac": "mk", "mao": "mi", "may": "ms", "tib": "bo", "wel": "cy", "alb": "sq",
    ]
}
