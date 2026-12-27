@testable import ChurnAPI
import Foundation
import Testing

/// A small pretend network: each URL either redirects, answers, or is unreachable.
private struct FakeNetwork: HTTPTransport {
    enum Reply: Sendable { case redirect(String), answer(Int, String) }
    let replies: [String: Reply]

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        var url = request.url!
        var hops = 0
        while hops < 5, case let .redirect(to)? = replies[url.absoluteString] {
            url = URL(string: to)!
            hops += 1
        }
        guard case let .answer(status, body)? = replies[url.absoluteString] else { throw URLError(.cannotFindHost) }
        return (Data(body.utf8), HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
}

private let churnMeta = #"{"api":{"versions":[1],"current":1},"features":["device-pairing","playback-client-tvos"]}"#
private let oldMeta = #"{"api":{"versions":[1],"current":1},"features":["device-pairing"]}"#

private func network(_ replies: [String: FakeNetwork.Reply]) -> ServerDiscovery {
    ServerDiscovery(transport: FakeNetwork(replies: replies))
}

@Suite struct FindingChurn {
    @Test func theTailnetNameRedirectsToTheHTTPSAddress() async {
        let found = await network([
            "http://churn": .redirect("https://churn.example.ts.net/"),
            "https://churn.example.ts.net/": .answer(200, "<html>"),
            "https://churn.example.ts.net/api/v1/meta": .answer(200, churnMeta),
        ]).find(ServerDiscovery.candidates(saved: nil, builtIn: nil))
        #expect(found == URL(string: "https://churn.example.ts.net"))
    }

    @Test func aBuiltInAddressComesFirst() async {
        let found = await network([
            "https://media.example.net": .answer(200, "<html>"),
            "https://media.example.net/api/v1/meta": .answer(200, churnMeta),
            "http://churn": .redirect("https://churn.example.ts.net/"),
            "https://churn.example.ts.net/": .answer(200, "<html>"),
            "https://churn.example.ts.net/api/v1/meta": .answer(200, churnMeta),
        ]).find(ServerDiscovery.candidates(saved: nil, builtIn: "media.example.net"))
        #expect(found == URL(string: "https://media.example.net"))
    }

    @Test func anUnreachableCandidateFallsThrough() async {
        let found = await network([
            "http://churn": .redirect("https://churn.example.ts.net/"),
            "https://churn.example.ts.net/": .answer(200, "<html>"),
            "https://churn.example.ts.net/api/v1/meta": .answer(200, churnMeta),
        ]).find(ServerDiscovery.candidates(saved: "old.example.net", builtIn: nil))
        #expect(found == URL(string: "https://churn.example.ts.net"))
    }

    @Test func somethingElseCalledChurnIsNotChurn() async {
        let found = await network([
            "http://churn": .answer(200, "<html>a printer</html>"),
            "http://churn/api/v1/meta": .answer(404, "not found"),
        ]).find(ServerDiscovery.candidates(saved: nil, builtIn: nil))
        #expect(found == nil)
    }

    @Test func aChurnTooOldForTheAppIsPassedOver() async {
        let found = await network([
            "http://churn": .redirect("https://churn.example.ts.net/"),
            "https://churn.example.ts.net/": .answer(200, "<html>"),
            "https://churn.example.ts.net/api/v1/meta": .answer(200, oldMeta),
        ]).find(ServerDiscovery.candidates(saved: nil, builtIn: nil))
        #expect(found == nil)
    }

    @Test func nothingAnswers() async {
        #expect(await network([:]).find(ServerDiscovery.candidates(saved: nil, builtIn: nil)) == nil)
    }
}

@Suite struct DiscoveryCandidates {
    @Test func savedThenBuiltInThenTheTailnetName() {
        let urls = ServerDiscovery.candidates(saved: "a.example.net", builtIn: "https://b.example.net/").map(\.absoluteString)
        #expect(urls == ["https://a.example.net", "https://b.example.net", "http://churn"])
    }

    @Test func noRepeatsAndNoBlanks() {
        let urls = ServerDiscovery.candidates(saved: "churn", builtIn: "  ").map(\.absoluteString)
        #expect(urls == ["https://churn", "http://churn"])
    }

    @Test func aBareNameIsAlsoTriedOverHTTP() {
        #expect(ServerDiscovery.typed("churn").map(\.absoluteString) == ["https://churn", "http://churn"])
        #expect(ServerDiscovery.typed("churn.example.net").map(\.absoluteString) == ["https://churn.example.net"])
        #expect(ServerDiscovery.typed("http://churn").map(\.absoluteString) == ["http://churn"])
        #expect(ServerDiscovery.typed("192.168.1.5:4000").map(\.absoluteString) == ["https://192.168.1.5:4000"])
    }
}
