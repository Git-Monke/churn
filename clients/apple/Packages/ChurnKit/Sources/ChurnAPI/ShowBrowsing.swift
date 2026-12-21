import Foundation

extension ShowEpisode {
    /// Downloaded, so it can play now.
    public var playable: Bool { availability == .jellyfin && jellyfinId != nil }

    /// Where a show's page starts in a season's episodes: the episode in
    /// progress or up next, then the first one not yet watched that can play,
    /// then the first that can play, then simply the first.
    /// - Parameter resumeId: the Jellyfin id of the show's episode in progress or up next.
    public static func start(in episodes: [ShowEpisode], resumeId: String?) -> ShowEpisode? {
        if let resumeId, let resume = episodes.first(where: { $0.jellyfinId == resumeId }) { return resume }
        // The first unwatched one after the last watched, so a gap left long ago doesn't win.
        let lastWatched = episodes.lastIndex { $0.played == true }
        let after = lastWatched.map { episodes.index(after: $0) } ?? episodes.startIndex
        return episodes[after...].first { $0.playable && $0.played != true }
            ?? episodes.first { $0.playable && $0.played != true }
            ?? episodes.first(where: \.playable)
            ?? episodes.first
    }
}
