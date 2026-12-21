import Foundation

/// Which release to download for an Apple TV: the highest quality that will
/// play directly, from a healthy swarm, at a size worth waiting for.
///
/// Playing directly matters on Apple TV: a stream Jellyfin converts as it
/// plays loses scrub previews, starts slower and can lose HDR and surround
/// sound. The release name is the only hint before downloading, read the same
/// way Churn does (server `release-compat.ts`): H.264 or HEVC video plays;
/// DTS or TrueHD audio is converted after download by Churn's media worker,
/// cheaply; AV1, Xvid, DivX, MPEG-2, VC-1, 10-bit H.264 and Dolby Vision disc
/// remuxes (profile 7) need the video converted, so they come last.
///
/// The order, first match wins, Churn's own order within each:
/// 1. 4K (on a 4K TV), plays directly, 10+ seeders, not a remux, at most 40 GB.
///    Web releases are HEVC with HDR10 or Dolby Vision profile 5 or 8, which
///    Apple TV 4K plays natively.
/// 2. 1080p, plays directly, 10+ seeders.
/// 3. 720p, plays directly, 10+ seeders.
/// 4. The same three qualities with any video, 5+ seeders (Churn's own bar).
/// 5. Anything Churn can send, 1080p first.
public enum AppleTVPick {
    public enum Playback: Int, Comparable, Sendable {
        /// H.264 or HEVC, audio Apple TV plays.
        case direct
        /// Video plays; DTS or TrueHD audio gets converted after download.
        case audioConversion
        /// The name doesn't say.
        case unknown
        /// The video needs converting.
        case conversion

        public static func < (a: Self, b: Self) -> Bool { a.rawValue < b.rawValue }

        /// Plays directly, at most after the cheap audio fix.
        var playsDirectly: Bool { self <= .audioConversion }
    }

    static let healthySeeders = 10
    static let minimumSeeders = 5
    static let largest4K = 40.0 * 1_000_000_000

    static func choose(from groups: [ReleaseList.Group], screen4K: Bool) -> ReleaseList.Release? {
        let byTier = Dictionary(groups.map { ($0.tier, $0.releases.filter(\.canGrab)) }, uniquingKeysWith: +)
        func pick(_ tier: Int, _ accept: (ReleaseList.Release) -> Bool) -> ReleaseList.Release? {
            // Fully direct before needing the audio fix; otherwise Churn's order.
            let fits = (byTier[tier] ?? []).filter(accept)
            return fits.first { playback($0.title) == .direct } ?? fits.first
        }
        func seeded(_ r: ReleaseList.Release, _ n: Int) -> Bool {
            r.protocolName == "usenet" || (r.seeders ?? 0) >= n
        }
        func sensible4K(_ r: ReleaseList.Release) -> Bool {
            !isRemux(r.title) && (r.sizeBytes ?? 0) <= largest4K
        }
        let direct = { (r: ReleaseList.Release) in playback(r.title).playsDirectly && seeded(r, healthySeeders) }

        if screen4K, let r = pick(3, { direct($0) && sensible4K($0) }) { return r }
        if let r = pick(2, direct) ?? pick(1, direct) { return r }
        let anyVideo = { (r: ReleaseList.Release) in seeded(r, minimumSeeders) }
        if let r = pick(2, anyVideo) ?? (screen4K ? pick(3, { anyVideo($0) && sensible4K($0) }) : nil) ?? pick(1, anyVideo) {
            return r
        }
        for tier in [2, 1, 3, 0] + byTier.keys.filter({ ![2, 1, 3, 0].contains($0) }).sorted() {
            if let r = byTier[tier]?.first { return r }
        }
        return nil
    }

    private static func token(_ body: String) -> Regex<AnyRegexOutput> {
        try! Regex("(?:^|[^a-z0-9])(?:\(body))(?:[^a-z0-9]|$)")
    }
    nonisolated(unsafe) private static let h264 = token("x[ .]?264|h[ .]?264|avc")
    nonisolated(unsafe) private static let hevc = token("x[ .]?265|h[ .]?265|hevc")
    nonisolated(unsafe) private static let tenBit = token("10[ .-]?bit|hi10p?")
    nonisolated(unsafe) private static let otherVideo = token("av1|xvid|divx|mpeg[ .-]?2|vc[ .-]?1")
    nonisolated(unsafe) private static let dolbyVision = token("dv|dovi|dolby[ .]?vision")
    nonisolated(unsafe) private static let remux = token("remux")
    nonisolated(unsafe) private static let hardAudio = token("dts(?:[ .-]?(?:hd|ma|x|es))?|truehd")

    static func isRemux(_ title: String) -> Bool { title.lowercased().contains(remux) }

    /// How a release will play on Apple TV, from its name.
    public static func playback(_ title: String) -> Playback {
        let name = title.lowercased()
        let isH264 = name.contains(h264), isHEVC = name.contains(hevc)
        if name.contains(otherVideo) { return .conversion }
        if isH264 && !isHEVC && name.contains(tenBit) { return .conversion }
        if name.contains(dolbyVision) && name.contains(remux) { return .conversion }
        if !isH264 && !isHEVC { return .unknown }
        return name.contains(hardAudio) ? .audioConversion : .direct
    }
}
