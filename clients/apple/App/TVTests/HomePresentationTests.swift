import SwiftUI
import Testing
@testable import Churn

@MainActor
@Suite struct HomePresentationTests {
    @Test(arguments: ["The Muppet Christmas Carol", "The Muppet Christmas Carol · 1992"])
    func longTitlesWrapAtPosterWidth(_ title: String) throws {
        func height(_ view: some View) throws -> Int {
            let label = view.frame(width: CardSize.posterWidth)
                .environment(\.dynamicTypeSize, .large)
            return try #require(ImageRenderer(content: label).cgImage).height
        }

        let single = try height(Text("Dune").font(.caption))
        let wrapped = try height(Text(verbatim: title).font(.caption))
        let shortCard = try height(ShelfTitleLabel(title: "Dune"))
        let longCard = try height(ShelfTitleLabel(title: title))
        #expect(wrapped > single)
        #expect(longCard - shortCard >= wrapped - single - 1)
    }

    @Test func searchReservesSpaceForFocusOnBothSides() throws {
        let results = SearchResults {
            Color.white.frame(width: CardSize.posterWidth, height: 10)
        }
        let renderer = ImageRenderer(content: results)
        renderer.scale = 1
        let image = try #require(renderer.cgImage)
        let context = try #require(CGContext(data: nil, width: image.width, height: image.height,
            bitsPerComponent: 8, bytesPerRow: image.width, space: CGColorSpaceCreateDeviceGray(),
            bitmapInfo: CGImageAlphaInfo.none.rawValue))
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        let row = UnsafeBufferPointer(start: try #require(context.data).assumingMemoryBound(to: UInt8.self),
                                      count: image.width)
        let left = try #require(row.firstIndex { $0 > 128 })
        let right = try #require(row.lastIndex { $0 > 128 })
        // A 40 pt inset still clipped the shadow beyond the focused poster on Apple TV 4K.
        #expect(left >= 72)
        #expect(image.width - right - 1 >= 72)
    }

    @Test func findSomethingNewLeavesRoomForTheLiftedTile() throws {
        func height(_ view: some View) throws -> CGFloat {
            let renderer = ImageRenderer(content: view.frame(width: CardSize.posterWidth)
                .environment(\.dynamicTypeSize, .large))
            renderer.scale = 1
            return CGFloat(try #require(renderer.cgImage).height)
        }
        let labels = VStack(alignment: .leading, spacing: 12) {
            Text("Find something new").font(.caption).lineLimit(1)
            Text("Search, or ask Siri").font(.caption).lineLimit(1)
        }
        let clearance = try height(FindSomethingNewLabel()) - height(labels) - CardSize.posterHeight
        #expect(clearance >= 23)
    }

    @Test func removingTheFocusedCardRevealsTheCurrentHero() throws {
        let original = try #require(URL(string: "https://example.invalid/old"))
        let movie = try #require(URL(string: "https://example.invalid/movie"))
        let next = try #require(URL(string: "https://example.invalid/new"))
        let focused = FocusedArt(hero: original, shelf: movie)
        #expect(focused.url == movie)
        #expect(focused.dimmed)
        #expect(FocusedArt(hero: next, shelf: movie).url == movie)

        let returned = FocusedArt(hero: next, shelf: nil)
        #expect(returned.url == next)
        #expect(!returned.dimmed)
        #expect(FocusedArt(hero: nil, shelf: nil).url == nil)
    }
}
