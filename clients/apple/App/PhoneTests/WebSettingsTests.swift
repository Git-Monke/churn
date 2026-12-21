import Foundation
import Testing
@testable import Churn

@Suite struct WebSettingsTests {
    @Test func pointsAtChurnsOwnSettingsPage() {
        let base = URL(string: "https://churn.example.net")!
        #expect(WebSettings.url(for: base)?.absoluteString == "https://churn.example.net/#/settings")
        #expect(WebSettings.url(for: URL(string: "https://churn.example.net/")!)?.absoluteString == "https://churn.example.net/#/settings")
        #expect(WebSettings.shortAddress(for: base) == "churn.example.net/#/settings")
    }
}
