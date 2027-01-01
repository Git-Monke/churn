import Foundation

/// Where a half-open iPhone Duo bends across the screen, as the two parts
/// either side of it. Nothing should sit across the fold: it is hard to read
/// and to tap there. iOS reports it as a "division" reserved region, and only
/// while the phone is partly folded; open flat or closed, there is no fold.
///
/// Sizes are in points, along the axis the fold divides.
public struct Fold: Equatable, Sendable {
    public enum Axis: Equatable, Sendable {
        /// The fold runs from side to side: one part above it, one below
        /// (the phone stands like a laptop on a table).
        case horizontal
        /// The fold runs from top to bottom: one part each side of it (held
        /// like a book).
        case vertical
    }

    public let axis: Axis
    /// Where the region around the fold begins and ends (its margins included),
    /// measured from the view's top edge (horizontal) or leading edge (vertical).
    public let start: Double
    public let end: Double
    /// The view's length along the same axis.
    public let length: Double

    /// The smallest part either side of the fold worth laying out for. A fold
    /// near an edge leaves one part too small to use, so it is ignored.
    public static let minimumPart = 200.0

    /// - Parameters:
    ///   - x, y, width, height: the division region's frame in the view.
    ///   - viewWidth, viewHeight: the view's size.
    /// - Returns: nil when the region doesn't divide the view into two usable parts.
    public init?(x: Double, y: Double, width: Double, height: Double, viewWidth: Double, viewHeight: Double) {
        guard width > 0, height > 0, viewWidth > 0, viewHeight > 0 else { return nil }
        // A region wider than it is tall runs from side to side.
        let horizontal = width >= height
        axis = horizontal ? .horizontal : .vertical
        length = horizontal ? viewHeight : viewWidth
        start = max(horizontal ? y : x, 0)
        end = min(horizontal ? y + height : x + width, length)
        guard start < end, start >= Self.minimumPart, length - end >= Self.minimumPart else { return nil }
    }

    /// The part before the fold: above it, or on its leading side.
    public var first: Double { start }
    /// The part after the fold: below it, or on its trailing side.
    public var second: Double { length - end }
}

/// How a title page lays out its picture, facts and buttons, and a show's
/// episodes, for the space it has.
public enum TitleArrangement: Equatable, Sendable {
    /// A phone: the picture, then everything else below it in one column.
    case stacked
    /// A wide screen with episodes: facts and buttons in a column of this
    /// width, the seasons and episodes beside it.
    case columns(firstWidth: Double)
    /// A wide screen and a movie (nothing to put beside its facts): the picture
    /// fills the screen behind them, so no half of the page is left empty.
    case immersive
    /// Folded like a book: the first part (its width) holds the picture, facts
    /// and buttons; the second, past the fold, starts at `secondStart` and holds
    /// the episodes, or the overview for a movie.
    case book(firstWidth: Double, secondStart: Double)
    /// Standing like a laptop: the picture and title fill the part above the
    /// fold (its height); buttons and the rest start below it at `belowStart`.
    case tabletop(aboveHeight: Double, belowStart: Double)

    /// - Parameters:
    ///   - layout: the window's layout.
    ///   - fold: the fold across this page, if the phone is partly folded.
    ///   - hasEpisodes: a show (with seasons and episodes), not a movie.
    public static func choose(layout: ScreenLayout, fold: Fold?, hasEpisodes: Bool) -> TitleArrangement {
        if let fold {
            switch fold.axis {
            case .vertical:
                return .book(firstWidth: fold.start - layout.margin, secondStart: fold.end)
            case .horizontal:
                return .tabletop(aboveHeight: fold.start, belowStart: fold.end)
            }
        }
        guard layout.titleInColumns else { return .stacked }
        return hasEpisodes ? .columns(firstWidth: layout.titleColumnWidth) : .immersive
    }
}
