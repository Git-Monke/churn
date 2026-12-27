import Foundation

// Phase 3, finding something to watch: Discover, Learn, people, and what is downloading.

/// A titled row of titles, as Churn's Discover and Learn pages show them.
public struct DiscoverRow: Decodable, Sendable, Hashable, Identifiable {
    /// "trending", "popular", "list:<id>", or a Learn shelf.
    public let id: String
    public let title: String
    public let subtitle: String?
    public let results: [SearchResult]
}

/// Radarr's suggestions for this person, ranked by what they watch and favourite.
public struct RecommendationsResponse: Decodable, Sendable {
    /// `ok`, or why Radarr didn't answer.
    public let state: String
    public let detail: String?
    public let results: [SearchResult]
}

public struct DiscoverResponse: Decodable, Sendable {
    public let state: String
    public let detail: String?
    public let rows: [DiscoverRow]
}

/// The films in a movie's series, if it is part of one.
public struct CollectionResponse: Decodable, Sendable {
    public struct Collection: Decodable, Sendable, Hashable {
        public let tmdbId: Int
        public let name: String
        public let overview: String?
        public let results: [SearchResult]
    }
    public let state: String
    public let collection: Collection?
}

public struct LearnSubject: Decodable, Sendable, Hashable, Identifiable {
    public let id: String
    public let label: String

    public init(id: String, label: String) {
        self.id = id
        self.label = label
    }
}

/// Documentaries and docuseries, a shelf per interest. Without a TMDB key in
/// Churn's settings (`no_key`) only what Radarr suggests is there.
public struct LearnResponse: Decodable, Sendable {
    public struct Interests: Decodable, Sendable {
        public let set: Bool
        public let topics: [String]
    }
    public let state: String
    /// What this person said they want to learn about, on Churn's web page.
    public let interests: Interests?
    public let rows: [DiscoverRow]
    public let subjects: [LearnSubject]
}

public struct LearnSubjectResponse: Decodable, Sendable {
    public let state: String
    public let subject: LearnSubject
    public let rows: [DiscoverRow]
}

/// Someone in the cast or crew, by Jellyfin's id for them.
public struct PersonCredit: Decodable, Sendable, Hashable, Identifiable {
    public let id: String
    public let name: String
    /// The character for cast, the job for crew.
    public let role: String?
    public let imageUrl: String?
}

public struct CreditsResponse: Decodable, Sendable {
    public let state: ServiceState
    public let cast: [PersonCredit]
    /// Directors and writers.
    public let crew: [PersonCredit]
}

public struct PersonResponse: Decodable, Sendable {
    public struct Person: Decodable, Sendable, Hashable {
        public let id: String
        public let name: String
        public let overview: String?
        /// An ISO date.
        public let born: String?
        public let birthplace: String?
        public let imageUrl: String?
    }
    public struct More: Decodable, Sendable {
        public let state: String
        public let results: [SearchResult]
    }
    public let person: Person
    /// Their movies and shows the household has, newest first.
    public let library: [LibraryItem]
    /// Their other films, from TMDB, when Churn has a TMDB key.
    public let more: More
}

/// Something Churn is downloading, from `/api/activity`.
public struct Download: Decodable, Sendable, Hashable {
    public enum Status: String, Decodable, Sendable { case queued, downloading, importing, warning }
    public let key: String
    public let kind: SearchResult.Kind
    public let title: String
    public let year: Int?
    public let imageUrl: String?
    public let tmdbId: Int?
    public let tvdbId: Int?
    public let status: Status
    /// 0 to 100.
    public let progress: Double
    public let timeLeft: String?
    /// Radarr's id for a movie, or Sonarr's for a show. Churn knows it from the
    /// torrent's tag even before its catalog has caught up with a title added
    /// seconds ago, when TMDB and TVDB ids, artwork and the real title are missing.
    public var movieId: Int? = nil
    public var seriesId: Int? = nil

    /// Radarr's or Sonarr's id, whichever fits the kind.
    public var arrId: Int? { kind == .movie ? movieId : seriesId }
}

/// A title requested in Sonarr or Radarr that isn't in the library yet, from
/// `/api/library/requested`.
public struct RequestedItem: Decodable, Sendable, Equatable {
    public struct AddedBy: Decodable, Sendable, Equatable {
        /// Jellyfin user id, as `AuthUser.id`.
        public let id: String
        public let name: String?
    }
    public let kind: SearchResult.Kind
    /// Radarr's or Sonarr's id.
    public let arrId: Int
    public let title: String
    public let year: Int?
    public let imageUrl: String?
    public let tmdbId: Int?
    public let tvdbId: Int?
    /// Who asked for it, when Churn recorded that.
    public let addedBy: AddedBy?
    /// Radarr or Sonarr has the file; the library may not list it yet.
    public let available: Bool
}

struct RequestedResponse: Decodable { let items: [RequestedItem] }

public struct ActivityResponse: Decodable, Sendable {
    public let items: [Download]
}

/// Downloads by the title they are for, so a card can show its own.
public struct Downloads: Sendable, Equatable {
    private var byTitle: [String: Download] = [:]
    /// Everything downloading, in Churn's order.
    public private(set) var items: [Download] = []

    public init(_ items: [Download] = []) {
        self.items = items
        for item in items {
            // Also by Churn's own key, for a download it couldn't match to a title.
            byTitle["download:\(item.key)"] = item
            if let arrId = item.arrId { byTitle[Self.arrKey(kind: item.kind, arrId: arrId)] = item }
            for key in Self.keys(kind: item.kind, tmdbId: item.tmdbId, tvdbId: item.tvdbId) {
                byTitle[key] = item
            }
        }
    }

    public func download(for result: SearchResult) -> Download? {
        Self.keys(kind: result.kind, tmdbId: result.tmdbId, tvdbId: result.tvdbId).lazy.compactMap { byTitle[$0] }.first
    }

    /// By an On its way key: "movie:<tmdb>", "series:<tvdb>" or "download:<Churn's key>".
    func download(forKey key: String) -> Download? { byTitle[key] }

    /// By Radarr's or Sonarr's id, for a download Churn couldn't name yet.
    func download(kind: SearchResult.Kind, arrId: Int) -> Download? { byTitle[Self.arrKey(kind: kind, arrId: arrId)] }

    public var isEmpty: Bool { items.isEmpty }

    private static func arrKey(kind: SearchResult.Kind, arrId: Int) -> String {
        kind == .movie ? "radarr:\(arrId)" : "sonarr:\(arrId)"
    }

    private static func keys(kind: SearchResult.Kind, tmdbId: Int?, tvdbId: Int?) -> [String] {
        // Radarr matches movies by TMDB id; Sonarr matches shows by TVDB id.
        switch kind {
        case .movie: tmdbId.map { ["movie:\($0)"] } ?? []
        case .series: tvdbId.map { ["series:\($0)"] } ?? []
        }
    }
}

public extension [LibraryItem] {
    /// The household's copy of a title from Discover, if it has one.
    func item(for result: SearchResult) -> LibraryItem? {
        switch result.kind {
        case .movie: result.tmdbId.flatMap { id in first { $0.type == .movie && $0.tmdbId == id } }
        case .series: result.tvdbId.flatMap { id in first { $0.type == .series && $0.tvdbId == id } }
        }
    }
}

public extension ChurnClient {
    func recommendations() async throws -> RecommendationsResponse { try await send(request(url("recommendations/movies"))) }
    func discover() async throws -> DiscoverResponse { try await send(request(url("discover/movies"))) }
    func similar(tmdbId: Int) async throws -> RecommendationsResponse {
        try await send(request(url("recommendations/similar/\(tmdbId)")))
    }
    func collection(tmdbId: Int) async throws -> CollectionResponse {
        try await send(request(url("recommendations/collection/\(tmdbId)")))
    }
    func learn() async throws -> LearnResponse { try await send(request(url("learn"))) }
    func learnSubject(_ id: String) async throws -> LearnSubjectResponse {
        try await send(request(url("learn/subjects/\(id)")))
    }
    func credits(itemId: String) async throws -> CreditsResponse { try await send(request(url("cast/\(itemId)"))) }
    func person(_ id: String) async throws -> PersonResponse { try await send(request(url("person/\(id)"))) }
    func requested() async throws -> [RequestedItem] {
        try await send(request(url("library/requested")), as: RequestedResponse.self).items
    }
    func downloads() async throws -> Downloads { Downloads(try await send(request(url("activity")), as: ActivityResponse.self).items) }

    /// Not interested: Radarr won't suggest the movie again, for anyone in the household.
    func hide(_ movie: SearchResult) async throws {
        guard let tmdbId = movie.tmdbId else { return }
        struct Body: Encodable { let tmdbId: Int; let title: String; let year: Int? }
        let req = try request(url("recommendations/hidden"), method: "POST",
                              body: Body(tmdbId: tmdbId, title: movie.title, year: movie.year))
        let (data, response) = try await transport.send(req)
        try Self.check(response, data)
    }

    /// A favourite steers this person's recommendations towards films like it.
    func favourite(_ movie: SearchResult) async throws {
        guard let tmdbId = movie.tmdbId else { return }
        struct Body: Encodable { let title: String; let year: Int?; let genres: [String]?; let imageUrl: String? }
        let req = try request(url("recommendations/favorites/\(tmdbId)"), method: "PUT",
                              body: Body(title: movie.title, year: movie.year, genres: movie.genres, imageUrl: movie.imageUrl))
        let (data, response) = try await transport.send(req)
        try Self.check(response, data)
    }
}
