import ChurnAPI
import Foundation
import Synchronization
@testable import Churn

/// Counts calls, such as asks to redraw the Top Shelf.
@MainActor
final class Counter {
    private(set) var value = 0
    func bump() { value += 1 }
}

/// Forwards to a `StubChurn` and keeps each request's body by route, so a
/// test can see what the app sent (which release it grabbed, say). Signed in
/// with someone else's test token ("token-alex"), Churn says it is them.
final class RecordingChurn: HTTPTransport {
    let stub: StubChurn
    private let bodies = Mutex<[(route: String, url: URL, body: Data?)]>([])

    init(_ stub: StubChurn) { self.stub = stub }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url!.path.replacingOccurrences(of: "/api/v1/", with: "")
        bodies.withLock { $0.append(("\(request.httpMethod ?? "GET") \(path)", request.url!, request.httpBody)) }
        let (data, response) = try await stub.send(request)
        // The stub is signed in as Sam whatever the token. Anyone else paired
        // in a test (token "token-alex") is themselves, so choosing them works.
        if path == "auth/session", response.statusCode == 200,
           let token = request.value(forHTTPHeaderField: "Authorization")?.replacingOccurrences(of: "Bearer ", with: ""),
           token.hasPrefix("token-"), case let id = String(token.dropFirst(6)), id != "sam" {
            let user: [String: Any] = ["id": id, "name": id.capitalized, "isAdmin": false]
            let body = try JSONSerialization.data(withJSONObject: ["authenticated": true, "user": user])
            return (body, response)
        }
        return (data, response)
    }

    /// The host of every request so far, in order.
    var hosts: [String] { bodies.withLock { $0.compactMap { $0.url.host() } } }

    /// The JSON body last sent to `route`, as a dictionary.
    func lastBody(_ route: String) -> [String: Any]? {
        guard let data = bodies.withLock({ $0.last { $0.route == route }?.body }) ?? nil else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }
}

/// The TV's model with fakes for everything outside it, and the fakes, so a
/// test can look at what the model did.
@MainActor
struct TVRig {
    let churn = StubChurn()
    let transport: RecordingChurn
    let store: MemoryPairingStore
    let defaults = freshDefaults()
    let cookies = MemoryCookieJar()
    let homeCache = HomeCache(folder: freshFolder())
    let shelf = TopShelfStore(folder: freshFolder().appending(path: "TopShelf", directoryHint: .isDirectory))
    let reloads = Counter()
    /// What the TV says on the Wi-Fi.
    let nearby = SilentAnnouncer()
    /// This test's own iCloud.
    let cloud = InMemoryCloudValues()
    let model: AppModel

    init(signedIn: Household? = nil, builtInServer: String? = nil, savedAddress: String? = nil,
         cloudAddress: String? = nil,
         demo: Bool = false, demoArrivals: Bool = false, screen4K: Bool = true, withTopShelf: Bool = true,
         prepare: (TVRig.Setup) -> Void = { _ in }) {
        store = MemoryPairingStore(signedIn)
        transport = RecordingChurn(churn)
        if let savedAddress { defaults.set(savedAddress, forKey: "serverAddress") }
        if let cloudAddress { cloud.set(cloudAddress, forKey: "serverAddress") }
        prepare(Setup(churn: churn, defaults: defaults, homeCache: homeCache))
        let reloads = reloads
        model = AppModel(services: AppServices(
            transport: transport, store: store, defaults: defaults, cloud: cloud, cookies: cookies,
            homeCache: homeCache,
            topShelf: withTopShelf ? shelf : nil, reloadTopShelf: { reloads.bump() },
            builtInServer: builtInServer, screen4K: { screen4K }, demo: demo, demoArrivals: demoArrivals,
            wait: { _ in try await Task.sleep(for: .milliseconds(5)) }, nearby: nearby))
    }

    /// What a test may set up before the model is made.
    struct Setup {
        let churn: StubChurn
        let defaults: UserDefaults
        let homeCache: HomeCache
    }

    /// Signed in as Sam and showing Home.
    static func ready(screen4K: Bool = true, prepare: (TVRig.Setup) -> Void = { _ in }) async -> TVRig {
        let rig = TVRig(signedIn: household(), screen4K: screen4K, prepare: prepare)
        await rig.model.start()
        return rig
    }
}

// MARK: JSON Churn would send

enum JSON {
    static func resume(_ id: String, title: String, kind: String = "movie", position: Int = 1_000_000_000,
                       upNext: Bool? = nil, seriesId: String? = nil, episodeTitle: String? = nil,
                       season: Int? = nil, episode: Int? = nil, percent: Double = 25) -> [String: Any] {
        var item: [String: Any] = ["id": id, "kind": kind, "title": title, "positionTicks": position,
                                   "runtimeTicks": 4_000_000_000, "playedPercentage": percent]
        if let upNext { item["upNext"] = upNext }
        if let seriesId { item["seriesId"] = seriesId }
        if let episodeTitle { item["episodeTitle"] = episodeTitle }
        if let season { item["seasonNumber"] = season }
        if let episode { item["episodeNumber"] = episode }
        return item
    }

    static func pairStart(code: String = "ABC123") -> [String: Any] {
        ["code": code, "pollToken": "poll", "approvePath": "/pair/\(code)",
         "pollIntervalSeconds": 1, "expiresAt": "2099-01-01T00:00:00Z"]
    }

    static func approved(token: String = "new-token", user: [String: Any]? = StubChurn.sam) -> [String: Any] {
        var json: [String: Any] = ["status": "approved", "token": token]
        if let user { json["user"] = user }
        return json
    }

    static func download(tmdbId: Int, status: String = "downloading", progress: Double = 40,
                         timeLeft: String? = "00:10:00") -> [String: Any] {
        var json: [String: Any] = ["key": "d\(tmdbId)", "kind": "movie", "title": "Something", "tmdbId": tmdbId,
                                   "status": status, "progress": progress]
        if let timeLeft { json["timeLeft"] = timeLeft }
        return json
    }

    static func releases(_ groups: [[String: Any]], state: String = "ready") -> [String: Any] {
        ["state": state, "fetchedAt": ISO8601DateFormatter().string(from: .now), "groups": groups]
    }

    static func group(tier: Int, _ releases: [(id: String, title: String)]) -> [String: Any] {
        ["tier": tier, "label": "\(tier)", "releases": releases.map {
            ["id": $0.id, "title": $0.title, "canGrab": true, "seeders": 100,
             "sizeBytes": 10_000_000_000.0, "protocol": "torrent"] as [String: Any]
        }]
    }
}

/// A search result for a movie or show Churn could get.
func searchResult(_ kind: SearchResult.Kind = .movie, id: Int, title: String = "Dune", year: Int? = 2021)
    throws -> SearchResult {
    var json: [String: Any] = ["key": "\(kind.rawValue):\(id)", "kind": kind.rawValue, "title": title,
                               "inLibrary": false]
    if let year { json["year"] = year }
    json[kind == .movie ? "tmdbId" : "tvdbId"] = id
    return try decode(SearchResult.self, json)
}

/// Several people paired with the stub Churn and nobody chosen. (`household`
/// always chooses someone: adding a person chooses them.)
func nobodyChosen(_ people: [(id: String, name: String)] = [("sam", "Sam"), ("alex", "Alex")]) -> Household {
    Household(baseURL: StubChurn.baseURL,
              people: people.map { PairedPerson(userId: $0.id, name: $0.name, token: "token-\($0.id)") })
}

/// On its way as saved for `person` on this Apple TV.
func savedArrivals(for person: String, in defaults: UserDefaults) -> ArrivalList? {
    defaults.data(forKey: "arrivals.\(person)").flatMap { try? JSONDecoder().decode(ArrivalList.self, from: $0) }
}

/// Saves On its way for `person`, as an earlier launch would have.
func saveArrivals(_ results: [SearchResult], for person: String, in defaults: UserDefaults,
                  at date: Date = .now, change: (inout ArrivalList) -> Void = { _ in }) {
    var list = ArrivalList()
    for result in results.reversed() { list.add(result, at: date) }
    change(&list)
    defaults.set(try! JSONEncoder().encode(list), forKey: "arrivals.\(person)")
}
