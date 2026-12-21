import Foundation

/// Churn's own settings page on the web. Settings for the whole household,
/// like the TMDB key, are changed there by an admin: Churn never takes them
/// from a paired app.
enum WebSettings {
    static func url(for server: URL) -> URL? {
        var text = server.absoluteString
        while text.hasSuffix("/") { text.removeLast() }
        return URL(string: text + "/#/settings")
    }

    /// The address to show where there's nothing to tap, as on the TV.
    static func shortAddress(for server: URL) -> String? {
        url(for: server).map { $0.absoluteString.replacingOccurrences(of: "https://", with: "") }
    }
}
