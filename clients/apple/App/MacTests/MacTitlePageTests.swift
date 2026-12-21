import Foundation
import Testing
@testable import Churn

/// How tall the picture across the top of a title page is.
@MainActor
@Suite struct MacTitlePageTests {
    @Test func aWideWindowGetsThePicturesOwnShapeUpToTheWindowsHeight() {
        // 1180 wide: 9/16 of it is 663.75, which fits in 760.
        #expect(MacTitlePage.heroHeight(viewport: CGSize(width: 1180, height: 760), series: false) == 663.75)
        // 2000 wide would be 1125 tall: capped at the window.
        #expect(MacTitlePage.heroHeight(viewport: CGSize(width: 2000, height: 1300), series: false) == 1125)
        #expect(MacTitlePage.heroHeight(viewport: CGSize(width: 2400, height: 1000), series: false) == 1000)
    }

    @Test func aShowLeavesRoomForItsEpisodes() {
        #expect(MacTitlePage.heroHeight(viewport: CGSize(width: 2400, height: 1000), series: true) == 720)
    }

    @Test func neverShorterThanTheFactsAndButtonsNeed() {
        #expect(MacTitlePage.heroHeight(viewport: CGSize(width: 640, height: 480), series: true) == 420)
    }
}
