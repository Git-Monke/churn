import Foundation

/// Times, durations and episode numbers, shared by the TV and iPhone apps.
enum Format {
    /// 198.5 → "3:18", 4000 → "1:06:40", in the viewer's locale.
    static func clock(_ seconds: Double) -> String {
        let total = Duration.seconds(Int(seconds))
        return total.formatted(.time(pattern: seconds >= 3600 ? .hourMinuteSecond : .minuteSecond))
    }

    /// 22 → "22 min", 106 → "1 hr, 46 min", in the viewer's locale.
    static func duration(minutes: Int) -> String {
        Duration.seconds(minutes * 60).formatted(.units(allowed: [.hours, .minutes], width: .abbreviated))
    }

    static func episode(_ season: Int?, _ episode: Int?) -> String? {
        guard let season, let episode else { return nil }
        return String(localized: "S\(season), E\(episode)", comment: "Season and episode number, e.g. S29, E4")
    }

    /// What VoiceOver says for `episode`: "Season 29, Episode 4", not "S twenty-nine, E four".
    static func spokenEpisode(_ season: Int?, _ episode: Int?) -> String? {
        guard let season, let episode else { return nil }
        return String(localized: "Season \(season), Episode \(episode)", comment: "Spoken season and episode number")
    }

    /// What VoiceOver says for a progress bar.
    static func watched(percent: Double) -> String {
        String(localized: "\(Int(min(max(percent, 0), 100).rounded())) percent watched")
    }

    static func facts(year: Int?, runtimeMinutes: Int?, rating: String? = nil) -> String {
        var parts: [String] = []
        if let year { parts.append(String(year)) }
        if let runtimeMinutes, runtimeMinutes > 0 { parts.append(duration(minutes: runtimeMinutes)) }
        if let rating { parts.append(rating) }
        return parts.joined(separator: " · ")
    }
}
