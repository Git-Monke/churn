import XCTest

/// The iPhone and iPad app, driven against its demo Churn in memory
/// (CHURN_DEMO=1 in a Debug build). Every launch starts unpaired with a fresh
/// demo library, so the tests share nothing and run in any order, in parallel.
@MainActor
final class PhoneUITests: XCTestCase {
    private var isPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    override func setUp() async throws {
        continueAfterFailure = false
    }

    override func tearDown() async throws {
        XCUIDevice.shared.orientation = .portrait
    }

    // MARK: Signing in

    func testSigningInShowsTheLibrary() {
        let app = signedIn()
        XCTAssertTrue(app.staticTexts["Continue Watching"].exists)
        XCTAssertTrue(app.buttons["Paddington 2"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["The Bear"].exists)
    }

    func testSigningOutReturnsToSignIn() {
        let app = signedIn()
        app.buttons["Account"].firstMatch.tap()
        app.buttons["Sign Out"].tap()
        XCTAssertTrue(app.buttons["Sign In with Passkey"].waitForExistence(timeout: 10))
    }

    // MARK: Navigation

    /// The iPhone's tab bar has its five tabs and no more: Movies and Shows
    /// belong to the iPad's sidebar (they once leaked into the tab bar).
    func testThePhoneTabBarHasFiveTabs() throws {
        try XCTSkipIf(isPad, "The iPad has a sidebar; see testTheIPadSidebarHasTheLibrary.")
        let app = signedIn()
        for tab in ["Home", "Discover", "On Its Way", "Downloads", "Search"] {
            XCTAssertTrue(app.tabBars.buttons[tab].exists, "\(tab) is missing from the tab bar")
        }
        XCTAssertFalse(app.tabBars.buttons["Movies"].exists)
        XCTAssertFalse(app.tabBars.buttons["Shows"].exists)
    }

    /// In landscape the iPad shows a sidebar like Apple's TV app, with the
    /// library by kind.
    func testTheIPadSidebarHasTheLibrary() throws {
        try XCTSkipUnless(isPad, "Only the iPad has a sidebar.")
        let app = signedIn(.landscapeLeft)
        // Sidebar items are cells.
        let movies = app.cells["Movies"]
        XCTAssertTrue(movies.waitForExistence(timeout: 5), "No Movies in the sidebar:\n\(app.debugDescription)")
        movies.tap()
        XCTAssertTrue(app.navigationBars["Movies"].waitForExistence(timeout: 5), "Movies didn't open:\n\(app.debugDescription)")
        XCTAssertTrue(app.buttons["Paddington 2, 2017"].firstMatch.waitForExistence(timeout: 5)
                      || app.staticTexts["Paddington 2"].firstMatch.exists)
        app.cells["Shows"].tap()
        XCTAssertTrue(app.navigationBars["Shows"].waitForExistence(timeout: 5))
    }

    func testEveryTabOpens() {
        let app = signedIn()
        openTab("On Its Way", in: app)
        XCTAssertTrue(app.navigationBars["On Its Way"].waitForExistence(timeout: 5))
        openTab("Downloads", in: app)
        XCTAssertTrue(app.navigationBars["Downloads"].waitForExistence(timeout: 5))
        openTab("Search", in: app)
        XCTAssertTrue(app.navigationBars["Search"].waitForExistence(timeout: 5))
        openTab("Home", in: app)
        XCTAssertTrue(app.navigationBars["Home"].waitForExistence(timeout: 5))
    }

    // MARK: Titles

    func testAMoviePageOffersPlay() {
        let app = signedIn()
        app.buttons["Paddington 2"].firstMatch.tap()
        let play = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Play' OR label BEGINSWITH 'Resume'"))
        XCTAssertTrue(play.firstMatch.waitForExistence(timeout: 10))
    }

    func testAShowPageListsItsEpisodes() {
        let app = signedIn()
        app.buttons["The Bear"].firstMatch.tap()
        let season = app.buttons["Season"]
        XCTAssertTrue(season.waitForExistence(timeout: 10))
        XCTAssertEqual(season.value as? String, "Season 2")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Pasta'")).firstMatch.exists
                      || app.buttons.matching(NSPredicate(format: "label CONTAINS 'Pasta'")).firstMatch.exists)
    }

    /// The same page in landscape: on a large screen it is two columns, and
    /// the episodes must not run up under the status bar and back button.
    func testAShowPageInLandscapeKeepsItsEpisodesBelowTheBackButton() throws {
        try XCTSkipUnless(isPad, "Two columns need a large screen.")
        let app = signedIn(.landscapeLeft)
        app.buttons["The Bear"].firstMatch.tap()
        let back = app.navigationBars.buttons.firstMatch
        // The season picker heads the episodes column.
        let season = app.buttons["Season"]
        XCTAssertTrue(season.waitForExistence(timeout: 10), "No season picker:\n\(app.debugDescription)")
        XCTAssertGreaterThanOrEqual(season.frame.minY, back.frame.maxY)
    }

    // MARK: Search

    func testSearchFindsTitlesChurnCanGet() {
        let app = signedIn()
        openTab("Search", in: app)
        XCTAssertTrue(app.staticTexts["Tap a movie to preview it or a show to choose seasons and episodes."].waitForExistence(timeout: 5))
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("dune")
        let result = app.staticTexts.matching(NSPredicate(format: "label == 'Dune: Part Two'")).firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 10))
        result.tap()
        XCTAssertTrue(app.buttons["Download"].firstMatch.waitForExistence(timeout: 10),
                      "Selecting a movie should offer Download on its preview.")
    }

    // MARK: Helpers

    /// Launches the demo and signs in. The intro animates the sign-in button
    /// in and swallows taps until it settles, so the tap is retried.
    func testHouseholdDownloadQuality() {
        let app = signedIn()
        app.buttons["Account"].firstMatch.tap()
        app.buttons["Settings…"].firstMatch.tap()
        let picker = app.buttons["householdQuality"].firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 10), app.debugDescription)
        picker.tap()
        let save = app.buttons["Save Space"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 5), app.debugDescription)
        save.tap()
        XCTAssertTrue(app.staticTexts["Prefers 1080p for everyone, even on a 4K display."].waitForExistence(timeout: 5), app.debugDescription)
    }

    private func signedIn(_ orientation: UIDeviceOrientation = .portrait) -> XCUIApplication {
        XCUIDevice.shared.orientation = orientation
        let app = XCUIApplication()
        app.launchEnvironment["CHURN_DEMO"] = "1"
        // The demo's real artwork comes from the internet; tests stay offline.
        app.launchEnvironment["CHURN_DEMO_IMAGES"] = "0"
        app.launch()
        let signIn = app.buttons["Sign In with Passkey"]
        XCTAssertTrue(signIn.waitForExistence(timeout: 20))
        let home = app.staticTexts["Continue Watching"]
        for _ in 0..<10 where !home.exists {
            if signIn.exists, signIn.isHittable { signIn.tap() }
            _ = home.waitForExistence(timeout: 3)
        }
        XCTAssertTrue(home.waitForExistence(timeout: 15), "Signing in to the demo Churn didn't reach Home")
        return app
    }

    /// A tab, from the tab bar on a phone or in iPad portrait, or the sidebar.
    private func openTab(_ name: String, in app: XCUIApplication) {
        // The iPad's floating tab buttons aren't inside an accessibility tab bar.
        let tab = isPad ? app.buttons[name].firstMatch : app.tabBars.buttons[name]
        if tab.exists, tab.isHittable { tab.tap() } else { app.cells[name].tap() }
    }
}
