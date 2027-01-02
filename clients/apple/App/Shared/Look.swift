import SwiftUI
#if os(iOS)
import UIKit
#endif

// How Churn looks on iPhone and iPad: the web app's colors, heading font and
// rounder artwork, on Apple's own bars, buttons and controls. The values are
// the dark theme's in the server's index.css. Mac and Apple TV share many of
// these views and keep the system's fonts and colors.

extension Brand {
    #if os(iOS)
    /// The web's --background: a warm, very dark brown.
    static let page = Color(red: 0.078, green: 0.067, blue: 0.059)
    /// The web's --foreground. Named on each text rather than set for the
    /// whole app, where it would also replace the accent on links and the
    /// system's own grays in sheets.
    static let text = Color(red: 0.957, green: 0.925, blue: 0.894)
    /// The web's --muted-foreground, for the second line of things.
    static let quiet = Color(red: 0.702, green: 0.655, blue: 0.612)
    static let artworkCorner = 16.0
    #else
    static let text = HierarchicalShapeStyle.primary
    static let quiet = HierarchicalShapeStyle.secondary
    static let artworkCorner = 10.0
    #endif
}

/// The sizes a heading comes in, each growing with the person's text size.
enum Heading {
    /// A page's own name, such as a movie's.
    case page
    /// A banner across a page.
    case banner
    /// A part of a page.
    case part
    /// A shelf or a short section.
    case shelf

    var font: Font {
        #if os(iOS)
        .custom(Self.face, size: size, relativeTo: style)
        #else
        .system(style).bold()
        #endif
    }

    private var style: Font.TextStyle {
        switch self {
        case .page: .largeTitle
        case .banner: .title
        case .part: .title2
        case .shelf: .title3
        }
    }

    #if os(iOS)
    /// Space Grotesk, the web's heading font (Phone/Fonts, listed in project.yml).
    static let face = "SpaceGrotesk-SemiBold"

    private var size: CGFloat {
        switch self {
        case .page: 34
        case .banner: 28
        case .part: 22
        case .shelf: 20
        }
    }

    /// The font is drawn wide for its size, so large headings close up a little.
    fileprivate var tracking: CGFloat { -size * 0.02 }
    #endif
}

extension View {
    func heading(_ heading: Heading) -> some View {
        #if os(iOS)
        self.heading(heading, in: Brand.text)
        #else
        font(heading.font)
        #endif
    }

    /// A heading in another color, such as one dimmed without a connection.
    func heading(_ heading: Heading, in color: some ShapeStyle) -> some View {
        #if os(iOS)
        font(heading.font).tracking(heading.tracking).foregroundStyle(color)
        #else
        font(heading.font).foregroundStyle(color)
        #endif
    }

    /// The shape of a poster or still. On iPhone and iPad a faint line keeps
    /// dark artwork from melting into the page.
    func artworkShape() -> some View {
        #if os(iOS)
        clipShape(.rect(cornerRadius: Brand.artworkCorner))
            .overlay { RoundedRectangle(cornerRadius: Brand.artworkCorner).strokeBorder(Brand.peach.opacity(0.14)) }
        #else
        clipShape(.rect(cornerRadius: Brand.artworkCorner))
        #endif
    }

    /// Churn's color behind a page in a navigation stack.
    func onChurnPage() -> some View {
        #if os(iOS)
        containerBackground(Brand.page, for: .navigation)
        #else
        self
        #endif
    }
}

#if os(iOS)
extension Brand {
    /// Page titles in the navigation bar, which SwiftUI has no way to style.
    @MainActor static func styleNavigationBars() {
        func font(_ size: CGFloat, _ style: UIFont.TextStyle) -> UIFont {
            let face = UIFont(name: Heading.face, size: size) ?? .systemFont(ofSize: size, weight: .bold)
            return UIFontMetrics(forTextStyle: style).scaledFont(for: face)
        }
        let bar = UINavigationBar.appearance()
        bar.largeTitleTextAttributes = [.font: font(34, .largeTitle), .kern: -0.7, .foregroundColor: UIColor(text)]
        bar.titleTextAttributes = [.font: font(17, .headline), .foregroundColor: UIColor(text)]
    }
}
#endif
