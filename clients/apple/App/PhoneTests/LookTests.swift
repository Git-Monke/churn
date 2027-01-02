#if os(iOS)
import SwiftUI
import Testing
import UIKit
@testable import Churn

@MainActor
@Suite struct LookTests {
    /// Without the font in the app, every heading would quietly be in the system's.
    @Test func theHeadingFontIsInTheApp() {
        #expect(UIFont(name: Heading.face, size: 20)?.fontName == Heading.face)
    }

    @Test(arguments: [Heading.page, .banner, .part, .shelf])
    func headingsGrowWithTheTextSize(heading: Heading) throws {
        func height(_ size: DynamicTypeSize) throws -> CGFloat {
            let text = Text(verbatim: "Movies").heading(heading).environment(\.dynamicTypeSize, size)
            return try #require(ImageRenderer(content: text).uiImage).size.height
        }
        #expect(try height(.accessibility3) > height(.large) * 1.2)
    }

    /// WCAG AAA (7:1), for the second line of things too.
    @Test func textIsEasyToReadOnThePage() {
        #expect(contrast(Brand.text, Brand.page) >= 7)
        #expect(contrast(Brand.quiet, Brand.page) >= 7)
    }

    /// Captions broke in the middle of a word at the largest text sizes.
    @Test(arguments: [(DynamicTypeSize.xxxLarge, false), (.accessibility1, true), (.accessibility5, true)])
    func buttonsStackWhenTheirCaptionsCannotFit(size: DynamicTypeSize, stacks: Bool) throws {
        let row = ActionRow { ForEach(0..<3) { _ in Color.red.frame(width: 40, height: 40) } }
            .environment(\.dynamicTypeSize, size)
        #expect(try #require(ImageRenderer(content: row).uiImage).size.height == (stacks ? 140 : 40))
    }

    private func contrast(_ one: Color, _ other: Color) -> Double {
        func luminance(_ color: Color) -> Double {
            let c = color.resolve(in: EnvironmentValues())
            return 0.2126 * Double(c.linearRed) + 0.7152 * Double(c.linearGreen) + 0.0722 * Double(c.linearBlue)
        }
        let pair = [luminance(one), luminance(other)].sorted()
        return (pair[1] + 0.05) / (pair[0] + 0.05)
    }
}
#endif
