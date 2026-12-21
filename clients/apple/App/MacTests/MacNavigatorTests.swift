import ChurnAPI
import Foundation
import Testing
@testable import Churn

@MainActor
@Suite struct MacNavigatorTests {
    private let movie = item(["id": "j1", "name": "Arrival", "type": "Movie"])
    private let show = item(["id": "j3", "name": "The Bear", "type": "Series"])

    private static func item(_ json: [String: Any]) -> ChurnAPI.LibraryItem {
        try! JSONDecoder().decode(ChurnAPI.LibraryItem.self, from: JSONSerialization.data(withJSONObject: json))
    }

    @Test func startsAtHomeWithNothingOpen() {
        let nav = MacNavigator()
        #expect(nav.current == .home)
        #expect(nav.paths.isEmpty)
    }

    @Test func shortcutsFollowTheSidebarOrder() {
        #expect(MacNavigator.Section.allCases.map(\.key) == ["1", "2", "3", "4", "5", "6"])
        #expect(MacNavigator.Section.allCases.first == .home)
    }

    @Test func showingFindPutsTheCursorThere() {
        let nav = MacNavigator()
        nav.show(.movies)
        #expect(nav.focusFind == 0)
        nav.show(.find)
        #expect(nav.current == .find)
        #expect(nav.focusFind == 1)
    }

    @Test func openingAddsToTheSectionShowing() {
        let nav = MacNavigator()
        nav.show(.movies)
        nav.open(movie)
        nav.open(movie)
        #expect(nav.paths[.movies] == [.title(movie)])
        nav.open(show)
        #expect(nav.paths[.movies] == [.title(movie), .title(show)])
        #expect(nav.paths[.home] == nil)
    }

    @Test func openingFromOnItsWayGoesHome() {
        let nav = MacNavigator()
        nav.show(.onItsWay)
        nav.open(movie)
        #expect(nav.current == .home)
        #expect(nav.paths[.home] == [.title(movie)])
    }

    @Test func eachSectionKeepsItsPages() {
        let nav = MacNavigator()
        nav.open(movie)
        nav.show(.shows)
        nav.open(show)
        nav.show(.home)
        #expect(nav.path(for: .home).wrappedValue == [.title(movie)])
        nav.popToTop()
        #expect(nav.paths[.home] == [])
        #expect(nav.paths[.shows] == [.title(show)])
    }

    @Test func goingToADestination() {
        let nav = MacNavigator()
        nav.go(.search("dune"))
        #expect(nav.current == .find)
        #expect(nav.query == "dune")
        nav.go(.onItsWay)
        #expect(nav.current == .onItsWay)
        nav.go(.page(show))
        #expect(nav.current == .home)
        #expect(nav.paths[.home] == [.title(show)])
    }
}
