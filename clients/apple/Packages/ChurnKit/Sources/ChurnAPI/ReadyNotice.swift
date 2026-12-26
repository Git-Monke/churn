import Foundation

/// What the iPhone says when a title it was waiting for arrives: one notice
/// per title, named for it, so a second arrival doesn't replace the first.
public struct ReadyNotice: Sendable, Equatable {
    /// Stable per title, so a repeat replaces rather than piles up.
    public let id: String
    public let title: String
    public let body: String
    /// The poster, as Churn names it (resolve it against the server).
    public let imageUrl: String?
    /// The On Its Way entry it opens.
    public let key: String

    /// Every ready notice starts with this, so they can be cleared together.
    public static let prefix = "ready."
    /// Groups them in Notification Center.
    public static let thread = "ready"

    public init(_ arrival: Arrival) {
        id = Self.prefix + arrival.key
        key = arrival.key
        title = arrival.title
        body = String(localized: "Ready to watch.", bundle: .module)
        imageUrl = arrival.imageUrl
    }

    /// The arrival key a notice's id names, or nil for any other notification.
    public static func key(fromId id: String) -> String? {
        id.hasPrefix(prefix) ? String(id.dropFirst(prefix.count)) : nil
    }
}
