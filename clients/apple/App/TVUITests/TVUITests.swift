import XCTest

/// The Apple TV app, driven with the Siri Remote against its demo Churn in
/// memory (CHURN_DEMO=1 in a Debug build). Each launch pairs afresh, so the
/// tests share nothing and run in any order.
@MainActor
final class TVUITests: XCTestCase {
    private let remote = XCUIRemote.shared

    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testHouseholdDownloadQuality() {
        let app = launched()
        moveToTab("Settings", in: app)
        let picker = app.cells["Download Quality"].firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 10), app.debugDescription)
        for _ in 0..<5 where !picker.hasFocus {
            remote.press(.down)
            _ = picker.wait(for: \.hasFocus, toEqual: true, timeout: 1)
        }
        XCTAssertTrue(picker.hasFocus, app.debugDescription)
        remote.press(.select)
        XCTAssertTrue(app.cells["Save Space"].firstMatch.waitForExistence(timeout: 5))
    }

    func testPairingShowsHome() {
        let app = launched()
        for tab in ["Home", "Movies", "Shows", "Search"] {
            XCTAssertTrue(app.tabBars.buttons[tab].exists || app.buttons[tab].exists, "\(tab) tab is missing")
        }
        // What was being watched leads Home, ready to resume.
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Resume'")).firstMatch.exists)
    }

    func testTheMoviesTabShowsTheLibrary() {
        let app = launched()
        moveToTab("Movies", in: app)
        XCTAssertTrue(app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS 'Paddington 2'")).firstMatch.waitForExistence(timeout: 10))
    }

    func testAShowPageListsItsEpisodes() {
        let app = launched()
        moveToTab("Shows", in: app)
        let bear = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'The Bear'")).firstMatch
        XCTAssertTrue(bear.waitForExistence(timeout: 10))
        remote.press(.down)
        remote.press(.select)
        let episode = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Pasta'")).firstMatch
        XCTAssertTrue(episode.waitForExistence(timeout: 10))
    }

    // MARK: Helpers

    private func launched() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["CHURN_DEMO"] = "1"
        // The demo's real artwork comes from the internet; tests stay offline.
        app.launchEnvironment["CHURN_DEMO_IMAGES"] = "0"
        app.launch()
        let resume = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Resume'")).firstMatch
        if !resume.waitForExistence(timeout: 20) {
            // The intro may still be playing: the remote's select skips it.
            remote.press(.select)
        }
        XCTAssertTrue(resume.waitForExistence(timeout: 20), "Pairing with the demo Churn didn't reach Home")
        return app
    }

    /// Up to the tab bar, then across until the tab has focus (a tvOS tab
    /// opens as it takes focus).
    private func moveToTab(_ name: String, in app: XCUIApplication) {
        remote.press(.up)
        let tab = app.tabBars.buttons[name]
        for _ in 0..<8 where !tab.hasFocus {
            remote.press(.right)
        }
        XCTAssertTrue(tab.hasFocus, "Couldn't move focus to \(name)")
    }
}
