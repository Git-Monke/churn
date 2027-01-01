import ChurnAPI
import Foundation
import Testing
@testable import Churn

/// Not interested and Favourite on Discover's cards, on iPhone, iPad and Mac.
@MainActor
@Suite struct DiscoveryTests {
    private func dune() throws -> SearchResult { try decode(Fixture.dune) }

    @Test func notInterestedHidesItAtOnceAndTellsChurn() async throws {
        let rig = await PhoneRig.ready()
        rig.churn.answer("POST recommendations/hidden", [:] as [String: Any])
        let movie = try dune()
        await rig.model.hide(movie)
        #expect(rig.model.hidden == [movie.key])
        #expect(rig.churn.body(of: "POST recommendations/hidden")?["tmdbId"] as? Int == 438_631)
    }

    @Test func notInterestedThatChurnRefusesComesBack() async throws {
        let rig = await PhoneRig.ready()
        rig.churn.answer("POST recommendations/hidden", status: 500, ["error": ["code": "boom", "message": "No."]])
        await rig.model.hide(try dune())
        #expect(rig.model.hidden.isEmpty)
    }

    @Test func aFavouriteIsMarkedAndSentToChurn() async throws {
        let rig = await PhoneRig.ready()
        rig.churn.answer("PUT recommendations/favorites/438631", [:] as [String: Any])
        let movie = try dune()
        await rig.model.favourite(movie)
        #expect(rig.model.favourites == [movie.key])
        #expect(rig.churn.body(of: "PUT recommendations/favorites/438631")?["title"] as? String == "Dune")
    }

    @Test func aFavouriteThatChurnRefusesIsUnmarked() async throws {
        let rig = await PhoneRig.ready()
        await rig.model.favourite(try dune())
        #expect(rig.model.favourites.isEmpty)
    }

    @Test func signingOutForgetsBoth() async throws {
        let rig = await PhoneRig.ready()
        rig.churn.answer("POST recommendations/hidden", [:] as [String: Any])
        rig.churn.answer("PUT recommendations/favorites/438631", [:] as [String: Any])
        await rig.model.hide(try dune())
        await rig.model.favourite(try dune())
        rig.model.signOut()
        #expect(rig.model.hidden.isEmpty)
        #expect(rig.model.favourites.isEmpty)
    }

    @Test func theDemoMarksThemWithoutAskingChurn() async throws {
        let rig = PhoneRig(demo: true)
        rig.model.phase = .signIn(StubChurn.baseURL)
        rig.churn.answer("POST tv/pair/start", Fixture.pairing())
        rig.churn.answer("GET tv/pair/ABC123", Fixture.approved)
        rig.model.signIn(presenting: FakeApprovalPage())
        #expect(await eventually { rig.model.phase == .ready })
        let movie = try dune()
        await rig.model.hide(movie)
        await rig.model.favourite(movie)
        #expect(rig.model.hidden == [movie.key])
        #expect(rig.model.favourites == [movie.key])
        #expect(!rig.churn.requested("POST recommendations/hidden"))
        #expect(!rig.churn.requested("PUT recommendations/favorites/438631"))
    }
}
