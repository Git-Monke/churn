import Foundation

/// Finds Churn without anyone typing its address on the TV.
///
/// It tries, in order: the address this Apple TV used before; one built into
/// the app (`ChurnServer` in Info.plist, empty in the public repo); and the
/// short name `churn` on the tailnet. Tailscale resolves short names on its
/// devices, and Churn's tailnet node answers `http://churn` with a redirect to
/// its HTTPS address, so following the redirect gives the address to use.
/// A candidate counts only if `/api/v1/meta` says it's a Churn this app can use.
public struct ServerDiscovery: Sendable {
    let transport: any HTTPTransport
    let timeout: TimeInterval

    public init(transport: any HTTPTransport = URLSessionTransport(), timeout: TimeInterval = 5) {
        self.transport = transport
        self.timeout = timeout
    }

    /// Churn's usual name for its node on a tailnet.
    public static let tailnetName = "churn"

    /// What to try, most specific first, without repeats.
    public static func candidates(saved: String?, builtIn: String?) -> [URL] {
        var urls: [URL] = []
        for text in [saved, builtIn].compactMap({ $0 }) { urls += typed(text) }
        urls.append(URL(string: "http://\(tailnetName)")!)
        var seen = Set<URL>()
        return urls.filter { seen.insert($0).inserted }
    }

    /// What someone typed: as given, and for a bare name like `churn`, also
    /// over http, where a tailnet node redirects to its HTTPS address.
    public static func typed(_ text: String) -> [URL] {
        guard let url = ChurnClient.parseAddress(text) else { return [] }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.contains("://"), let host = url.host(), !host.contains("."), !host.contains(":") else { return [url] }
        var plain = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        plain.scheme = "http"
        return [url, plain.url!]
    }

    /// The first candidate that is a Churn this app can use, as its base URL.
    public func find(_ candidates: [URL]) async -> URL? {
        for candidate in candidates {
            if Task.isCancelled { return nil }
            if let found = await resolve(candidate) { return found }
        }
        return nil
    }

    /// Follows any redirect from `candidate` and checks what it lands on.
    public func resolve(_ candidate: URL) async -> URL? {
        var request = URLRequest(url: candidate)
        request.timeoutInterval = timeout
        guard let (_, response) = try? await transport.send(request),
              let landed = response.url,
              let base = Self.base(of: landed) else { return nil }
        let client = ChurnClient(baseURL: base, transport: transport)
        guard let meta = try? await client.meta(), (try? Compatibility.check(meta)) != nil else { return nil }
        return base
    }

    /// Scheme, host and port only.
    static func base(of url: URL) -> URL? {
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false), parts.host != nil else { return nil }
        parts.path = ""
        parts.query = nil
        parts.fragment = nil
        return parts.url
    }
}
