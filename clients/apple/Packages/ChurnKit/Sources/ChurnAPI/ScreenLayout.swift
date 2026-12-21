import Foundation

/// How big the iPhone app draws things for the space it has. A phone, or the
/// small outer screen of iPhone Duo, gets the phone layout. The large inner
/// screen (and any other wide, regular-width window) gets bigger posters, wider
/// margins, and a title page in two columns, rather than a stretched phone.
///
/// Sizes are in points. The app works it out again whenever the window
/// changes size, as when iPhone Duo folds or unfolds.
public struct ScreenLayout: Equatable, Sendable {
    /// The phone layout, or the one for a large screen.
    public enum Size: Equatable, Sendable { case compact, large }

    public let size: Size
    /// The width of the window.
    public let width: Double

    /// The narrowest regular-width window that gets the large layout. A
    /// regular-width window narrower than this is still a phone's worth of
    /// space. iPhone Duo's inner screen is 669 points wide upright.
    public static let largeMinimumWidth = 600.0

    /// The narrowest window with room for a title page in two columns. The
    /// inner screen on its side (951 points) has it; upright, it does not.
    public static let columnsMinimumWidth = 820.0

    /// - Parameters:
    ///   - width: the window's width.
    ///   - regularWidth: whether the window's horizontal size class is regular.
    public init(width: Double, regularWidth: Bool) {
        self.width = max(width, 0)
        size = regularWidth && width >= Self.largeMinimumWidth ? .large : .compact
    }

    public var isLarge: Bool { size == .large }

    /// Space at the left and right of the content: the same as the
    /// navigation bar's, so the content lines up under a screen's title.
    public var margin: Double { 20 }

    /// A poster's width in a Home shelf. On a large screen it grows with the
    /// window, so a big iPad shows posters at a size worth looking at rather
    /// than a strip of small ones: about seven across, 150 to 210 points.
    public var shelfPosterWidth: Double { isLarge ? min(max(width / 6.8, 150), 210) : 116 }

    /// A Continue Watching card's width: about three across on a large
    /// screen, 340 to 460 points.
    public var continueCardWidth: Double { isLarge ? min(max(width * 0.34, 340), 460) : 260 }

    /// The smallest and largest poster in a grid (search and On Its Way).
    /// Three across on a phone; on a large screen, as many as fit at a size
    /// you can still read the titles under.
    public var gridPosterWidth: ClosedRange<Double> { isLarge ? 140...190 : 104...150 }

    /// Space between posters in a grid, across and down.
    public var gridSpacing: (across: Double, down: Double) { isLarge ? (20, 28) : (14, 22) }

    /// The width of an episode's still in a season's list.
    public var episodeStillWidth: Double { isLarge ? 180 : 140 }

    /// Whether a title page puts its facts and buttons beside its seasons and
    /// episodes, rather than above them.
    public var titleInColumns: Bool { isLarge && width >= Self.columnsMinimumWidth }

    /// The width of a title page's first column (its facts, buttons and
    /// overview) when it has two: about two fifths of the window, so lines
    /// stay short enough to read, between 320 and 460 points.
    public var titleColumnWidth: Double {
        min(max((width - 3 * margin) * 0.42, 320), 460)
    }

    /// The widest a list (Downloads) grows, so rows don't stretch across a
    /// large screen.
    public var readableWidth: Double? { isLarge ? 720 : nil }
}
