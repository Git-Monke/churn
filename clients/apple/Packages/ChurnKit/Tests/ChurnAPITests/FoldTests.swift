import ChurnAPI
import Testing

@Suite struct Folds {
    // iPhone Duo's inner screen on its side is 951 x 669 points; the region
    // around the fold is 40 points (the fold, and 20 points either side).

    @Test func aWideRegionIsAFoldFromSideToSide() throws {
        let fold = try #require(Fold(x: 0, y: 314, width: 951, height: 40, viewWidth: 951, viewHeight: 669))
        #expect(fold.axis == .horizontal)
        #expect(fold.start == 314)
        #expect(fold.end == 354)
        #expect(fold.first == 314)
        #expect(fold.second == 315)
    }

    @Test func aTallRegionIsAFoldFromTopToBottom() throws {
        let fold = try #require(Fold(x: 455, y: 0, width: 40, height: 669, viewWidth: 951, viewHeight: 669))
        #expect(fold.axis == .vertical)
        #expect(fold.start == 455)
        #expect(fold.end == 495)
        #expect(fold.second == 456)
    }

    @Test(arguments: [
        (x: 0.0, y: 0.0, width: 0.0, height: 0.0),      // no region
        (x: 0.0, y: 100.0, width: 951.0, height: 40.0),  // too near the top to use the part above
        (x: 0.0, y: 560.0, width: 951.0, height: 40.0),  // too near the bottom
        (x: 0.0, y: 700.0, width: 951.0, height: 40.0),  // outside the view
    ])
    func aRegionThatLeavesNoUsablePartIsIgnored(x: Double, y: Double, width: Double, height: Double) {
        #expect(Fold(x: x, y: y, width: width, height: height, viewWidth: 951, viewHeight: 669) == nil)
    }

    @Test func aRegionReachingPastTheViewIsCutToIt() throws {
        let fold = try #require(Fold(x: -10, y: 314, width: 980, height: 40, viewWidth: 951, viewHeight: 669))
        #expect(fold.start == 314)
        #expect(fold.end == 354)
    }
}

@Suite struct TitleArrangements {
    private let phone = ScreenLayout(width: 402, regularWidth: false)
    private let wide = ScreenLayout(width: 951, regularWidth: true)
    private let upright = ScreenLayout(width: 669, regularWidth: true)

    @Test func aPhoneStacksEverything() {
        #expect(TitleArrangement.choose(layout: phone, fold: nil, hasEpisodes: true) == .stacked)
        #expect(TitleArrangement.choose(layout: phone, fold: nil, hasEpisodes: false) == .stacked)
        // The large screen upright isn't wide enough for two columns.
        #expect(TitleArrangement.choose(layout: upright, fold: nil, hasEpisodes: true) == .stacked)
    }

    @Test func aWideShowPutsEpisodesBesideItsFacts() {
        #expect(TitleArrangement.choose(layout: wide, fold: nil, hasEpisodes: true)
            == .columns(firstWidth: wide.titleColumnWidth))
    }

    @Test func aWideMovieFillsTheScreenWithItsPicture() {
        // A movie has nothing to put in a second column.
        #expect(TitleArrangement.choose(layout: wide, fold: nil, hasEpisodes: false) == .immersive)
    }

    @Test func folded_likeABook_thePageSplitsAtTheFold() throws {
        let fold = try #require(Fold(x: 455, y: 0, width: 40, height: 669, viewWidth: 951, viewHeight: 669))
        for episodes in [true, false] {
            #expect(TitleArrangement.choose(layout: wide, fold: fold, hasEpisodes: episodes)
                == .book(firstWidth: 455 - wide.margin, secondStart: 495))
        }
    }

    @Test func standingLikeALaptop_thePictureFillsThePartAboveTheFold() throws {
        let fold = try #require(Fold(x: 0, y: 314, width: 951, height: 40, viewWidth: 951, viewHeight: 669))
        #expect(TitleArrangement.choose(layout: wide, fold: fold, hasEpisodes: false)
            == .tabletop(aboveHeight: 314, belowStart: 354))
        // Even upright, where two columns wouldn't fit.
        let uprightFold = try #require(Fold(x: 0, y: 455, width: 669, height: 40, viewWidth: 669, viewHeight: 951))
        #expect(TitleArrangement.choose(layout: upright, fold: uprightFold, hasEpisodes: true)
            == .tabletop(aboveHeight: 455, belowStart: 495))
    }
}
