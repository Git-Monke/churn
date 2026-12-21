import ChurnAPI
import Foundation

/// A place in the app that something outside it asked for: a `churn://`
/// link, Siri, Shortcuts, Spotlight or Handoff. Playing goes straight to
/// `PhoneModel.playing`; the rest is taken by the app's views, which go there.
enum Destination: Hashable {
    /// A movie's or show's page.
    case page(ChurnAPI.LibraryItem)
    /// Search, with these words in the field.
    case search(String)
    case onItsWay
}

/// Handoff between iPhone, iPad and Mac: the title someone is looking at, or
/// what they're watching and where. The type names are also listed under
/// `NSUserActivityTypes` in each app's Info.plist.
struct ChurnActivity: Equatable {
    static let titleType = "org.example.churn.title"
    static let watchingType = "org.example.churn.watching"

    enum Kind: Equatable {
        case title(itemId: String)
        case watching(PlayRequest, seconds: Double)
    }

    var kind: Kind
    /// The Churn it came from. Another Churn's titles are not this one's.
    var server: URL

    var type: String {
        switch kind {
        case .title: Self.titleType
        case .watching: Self.watchingType
        }
    }

    var userInfo: [String: Any] {
        switch kind {
        case let .title(itemId):
            ["server": server.absoluteString, "itemId": itemId]
        case let .watching(request, seconds):
            ["server": server.absoluteString, "itemId": request.itemId, "title": request.title,
             "seconds": seconds]
        }
    }

    init(_ kind: Kind, server: URL) {
        self.kind = kind
        self.server = server
    }

    init?(type: String, userInfo: [AnyHashable: Any]?) {
        guard let info = userInfo,
              let server = (info["server"] as? String).flatMap(URL.init(string:)),
              let itemId = info["itemId"] as? String, !itemId.isEmpty else { return nil }
        switch type {
        case Self.titleType:
            kind = .title(itemId: itemId)
        case Self.watchingType:
            let seconds = (info["seconds"] as? Double) ?? (info["seconds"] as? Int).map(Double.init) ?? 0
            kind = .watching(PlayRequest(itemId: itemId, title: info["title"] as? String ?? "",
                                         startSeconds: max(seconds, 0)),
                             seconds: max(seconds, 0))
        default:
            return nil
        }
        self.server = server
    }

    /// Whether two addresses are the same Churn: the same host and port,
    /// whether reached by http or https.
    static func sameChurn(_ one: URL, _ other: URL) -> Bool {
        one.host()?.lowercased() == other.host()?.lowercased() && one.port == other.port
    }
}

extension PhoneModel {
    /// A `churn://` link: play resumes a movie or episode where it was left
    /// (a show opens its page); title opens the page.
    func open(_ link: DeepLink) {
        onceReady { [self] in
            switch link {
            case let .play(itemId):
                if let show = library.first(where: { $0.id == itemId && $0.type == .series }) {
                    destination = .page(show)
                } else {
                    play(PlayRequest(itemId: itemId, title: name(of: itemId)))
                }
            case let .title(itemId):
                if let item = library.first(where: { $0.id == itemId }) { destination = .page(item) }
            }
        }
    }

    /// "Play South Park in Churn": a movie plays from where it was left, a
    /// show from its episode in progress or up next, or opens its page when
    /// there is none. Nothing in the library by that name opens Search with it.
    func playSpoken(_ term: String, kind: ChurnAPI.LibraryItem.Kind? = nil) {
        onceReady { [self] in
            guard let item = SpokenTitle.match(term, in: library, kind: kind) else {
                destination = .search(term)
                return
            }
            playOrOpen(item)
        }
    }

    /// Plays a movie (resuming), a show's episode in progress or up next, or
    /// opens a show with nothing started.
    func playOrOpen(_ item: ChurnAPI.LibraryItem) {
        switch item.type {
        case .movie:
            play(PlayRequest(itemId: item.id, title: item.name))
        case .series:
            if let episode = resumeItem(forSeries: item.id) {
                play(PlayRequest(itemId: episode.id, title: episode.episodeTitle ?? episode.title))
            } else {
                destination = .page(item)
            }
        }
    }

    func showSearch(_ term: String) {
        onceReady { [self] in destination = .search(term) }
    }

    func showOnItsWay() {
        onceReady { [self] in destination = .onItsWay }
    }

    /// Opens what another of this person's devices handed off. Returns false
    /// for something this app can't use: another Churn's, or not Churn's.
    @discardableResult
    func continueActivity(type: String, userInfo: [AnyHashable: Any]?) -> Bool {
        guard let activity = ChurnActivity(type: type, userInfo: userInfo) else { return false }
        if let mine = client?.baseURL, !ChurnActivity.sameChurn(mine, activity.server) { return false }
        onceReady { [self] in
            guard let client, ChurnActivity.sameChurn(client.baseURL, activity.server) else { return }
            switch activity.kind {
            case let .title(itemId):
                if let item = library.first(where: { $0.id == itemId }) { destination = .page(item) }
            case let .watching(request, _):
                let title = request.title.isEmpty ? name(of: request.itemId) : request.title
                play(PlayRequest(itemId: request.itemId, title: title, startSeconds: request.startSeconds))
            }
        }
        return true
    }

    /// For Handoff: the page being looked at, from this Churn.
    func activity(forTitle itemId: String) -> ChurnActivity? {
        client.map { ChurnActivity(.title(itemId: itemId), server: $0.baseURL) }
    }

    /// For Handoff: what's playing, and where it has got to.
    func activity(watching request: PlayRequest, at seconds: Double) -> ChurnActivity? {
        client.map { ChurnActivity(.watching(request, seconds: max(seconds, 0)), server: $0.baseURL) }
    }

    /// A movie's or episode's name, from the library or Continue Watching.
    private func name(of itemId: String) -> String {
        if let item = library.first(where: { $0.id == itemId }) { return item.name }
        if let item = continueWatching.first(where: { $0.id == itemId }) { return item.episodeTitle ?? item.title }
        return ""
    }
}
