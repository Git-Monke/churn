import ChurnAPI
import SwiftUI

// The phone layout, or the large one for the inner screen of iPhone Duo
// (ChurnKit's ScreenLayout). Read from the window's size and size class, and
// read again whenever they change, so folding or unfolding redraws the app in
// place: the same views and the same state, at new sizes.

extension EnvironmentValues {
    @Entry var screenLayout = ScreenLayout(width: 402, regularWidth: false)
}

extension View {
    /// Works out the layout for this view's width and hands it to everything inside.
    func screenLayout() -> some View { modifier(ScreenLayoutReader()) }
}

private struct ScreenLayoutReader: ViewModifier {
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var width = 402.0

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: Double.self) { $0.size.width } action: { width = $0 }
            .environment(\.screenLayout, ScreenLayout(width: width, regularWidth: sizeClass == .regular))
    }
}

/// Posters in a grid: three across on a phone, more on a large screen.
extension ScreenLayout {
    var gridColumns: [GridItem] {
        [GridItem(.adaptive(minimum: gridPosterWidth.lowerBound, maximum: gridPosterWidth.upperBound),
                  spacing: gridSpacing.across, alignment: .top)]
    }
}

// The fold across a half-open iPhone Duo (ChurnKit's Fold), read from the
// system's "division" reserved region. iOS reports it only from 27.1, and only
// while the phone is partly folded; anywhere else there is none.

extension View {
    /// Finds the fold across this view, if any, and keeps `fold` up to date
    /// as the hinge moves. Measured in this view's own frame.
    func readFold(into fold: Binding<Fold?>) -> some View { modifier(FoldReader(fold: fold)) }
}

private struct FoldReader: ViewModifier {
    @Binding var fold: Fold?
    /// Changes as the hinge moves, so the fold is looked for again.
    @State private var hinge = 0

    func body(content: Content) -> some View {
        #if compiler(>=6.4)
        if #available(iOS 27.1, *) {
            content
                .background {
                    GeometryReader { proxy in
                        let found = Self.fold(in: proxy)
                        Color.clear.onChange(of: found, initial: true) { _, new in
                            withAnimation(.smooth) { fold = new }
                        }
                    }
                    .id(hinge)
                }
                .onHingeChange { _, new in hinge = Self.key(new.hinge?.status) }
        } else {
            content
        }
        #else
        content
        #endif
    }

    #if compiler(>=6.4)
    @available(iOS 27.1, *)
    private static func fold(in proxy: GeometryProxy) -> Fold? {
        guard let frame = proxy.reservedRegions(kind: .division).first(where: \.isActive)?.frame else { return nil }
        return Fold(x: frame.minX, y: frame.minY, width: frame.width, height: frame.height,
                    viewWidth: proxy.size.width, viewHeight: proxy.size.height)
    }

    @available(iOS 27.1, *)
    private static func key(_ status: DeviceHinge.Status?) -> Int {
        switch status {
        case .closed?: 1
        case .partiallyOpen?: 2
        case .fullyOpen?: 3
        default: 0
        }
    }
    #endif
}
