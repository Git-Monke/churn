#if os(iOS)
import ChurnAPI
import SwiftUI
import Testing
@testable import Churn

@MainActor
@Suite struct MoviePreviewTests {
    @Test func aPhonePosterFitsTheFullTitleAndYear() throws {
        let width = ScreenLayout(width: 390, regularWidth: false).gridPosterWidth.lowerBound
        let title = "The Muppet Christmas Carol"
        func height(_ name: String) throws -> Int {
            let card = PosterCard(url: nil, title: name, symbol: "film", status: nil) {
                Text(verbatim: "1992")
            }
            .frame(width: width)
            .environment(\.dynamicTypeSize, .large)
            return try #require(ImageRenderer(content: card).cgImage).height
        }
        let reference = Text(verbatim: title)
            .font(.footnote.weight(.semibold))
            .frame(width: width)
            .environment(\.dynamicTypeSize, .large)
        let wrapped = try #require(ImageRenderer(content: reference).cgImage).height
        let single = try #require(ImageRenderer(content: Text("Dune").font(.footnote.weight(.semibold))
            .environment(\.dynamicTypeSize, .large)).cgImage).height
        #expect(wrapped > single)
        #expect(try height(title) - height("Dune") >= wrapped - single - 1)
    }

    @Test(arguments: [ColorScheme.dark, .light])
    func downloadLabelContrastsWithItsFill(scheme: ColorScheme) throws {
        let rig = PhoneRig()
        let button = GetMovieButton(result: try decode(Fixture.dune))
            .environment(rig.model)
            .environment(\.colorScheme, scheme)
            .environment(\.dynamicTypeSize, .large)
            .frame(width: 200)
        let renderer = ImageRenderer(content: button)
        renderer.scale = 2
        let image = try #require(renderer.cgImage)
        // Sample the centre of the button only, away from the corners and help text.
        let crop = try #require(image.cropping(to: CGRect(x: 80, y: 20, width: 240, height: 28)))
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        var pixels = [UInt8](repeating: 0, count: crop.width * crop.height * 4)
        try pixels.withUnsafeMutableBytes { buffer in
            let context = try #require(CGContext(data: buffer.baseAddress, width: crop.width, height: crop.height,
                bitsPerComponent: 8, bytesPerRow: crop.width * 4, space: space,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.draw(crop, in: CGRect(x: 0, y: 0, width: crop.width, height: crop.height))
        }
        func linear(_ byte: UInt8) -> Double {
            let value = Double(byte) / 255
            return value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
        }
        var luminance = [Double]()
        for i in stride(from: 0, to: pixels.count, by: 4) where pixels[i + 3] == 255 {
            luminance.append(0.2126 * linear(pixels[i]) + 0.7152 * linear(pixels[i + 1]) + 0.0722 * linear(pixels[i + 2]))
        }
        // Ignore isolated pixels and antialiased edges.
        try #require(luminance.count > 200)
        luminance.sort()
        let ratio = (luminance[luminance.count - 100] + 0.05) / (luminance[99] + 0.05)
        #expect(ratio >= 4.5)
    }
}
#endif
