// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "ChurnKit",
    defaultLocalization: "en",
    // iOS for the iPhone app; macOS so the tests run with `swift test` on the Mac, in parallel.
    platforms: [.tvOS(.v26), .iOS(.v26), .macOS(.v26)],
    products: [
        .library(name: "ChurnAPI", targets: ["ChurnAPI"]),
        .library(name: "ChurnPlayback", targets: ["ChurnPlayback"]),
    ],
    targets: [
        .target(name: "ChurnAPI", resources: [.process("Localizable.xcstrings")]),
        .target(name: "ChurnPlayback", dependencies: ["ChurnAPI"], resources: [.process("Localizable.xcstrings")]),
        .testTarget(name: "ChurnAPITests", dependencies: ["ChurnAPI"]),
        .testTarget(name: "ChurnPlaybackTests", dependencies: ["ChurnPlayback"]),
    ]
)
