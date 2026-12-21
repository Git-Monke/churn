import SwiftUI
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

extension Brand {
    /// The accent on iPhone, iPad and Mac: the wordmark's peach in Dark Mode,
    /// a deeper amber in Light Mode, where peach on white can't be read.
    static let accent = adaptive(dark: (1.0, 0.878, 0.761), light: (0.66, 0.36, 0.13))
    /// Text on a filled accent button.
    static let onAccent = adaptive(dark: (0.067, 0.067, 0.067), light: (1, 1, 1))

    private static func adaptive(dark: (Double, Double, Double), light: (Double, Double, Double)) -> Color {
        #if canImport(UIKit)
        Color(uiColor: UIColor { traits in
            let rgb = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: rgb.0, green: rgb.1, blue: rgb.2, alpha: 1)
        })
        #else
        Color(nsColor: NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            let rgb = isDark ? dark : light
            return NSColor(red: rgb.0, green: rgb.1, blue: rgb.2, alpha: 1)
        })
        #endif
    }
}

/// What this device is called in the app's sentences, "iPhone", "iPad" or
/// "Mac", so an iPad isn't told to approve "this iPhone".
enum ThisDevice {
    #if canImport(UIKit)
    @MainActor static var name: String { UIDevice.current.model }
    #else
    @MainActor static var name: String { "Mac" }
    #endif
}

extension View {
    /// Shows that something can be clicked or tapped: the system highlight
    /// under an iPad's pointer; on a Mac, the card lifts a little under it.
    func pointerHover() -> some View { modifier(PointerHover()) }
}

private struct PointerHover: ViewModifier {
    #if os(macOS)
    @State private var hovering = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    #endif

    func body(content: Content) -> some View {
        #if os(macOS)
        content
            .scaleEffect(hovering && !reduceMotion ? 1.03 : 1)
            .brightness(hovering ? 0.04 : 0)
            .animation(.smooth(duration: 0.18), value: hovering)
            .onHover { hovering = $0 }
            .pointerStyle(.link)
        #else
        content.hoverEffect(.highlight)
        #endif
    }
}
