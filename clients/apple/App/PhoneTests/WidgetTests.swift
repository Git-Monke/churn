import ChurnAPI
import Foundation
import Testing
@testable import Churn

/// The Home Screen widgets' files: what the model saves for them, and when it
/// asks WidgetKit to redraw.
@MainActor
@Suite struct WidgetTests {
    private func resuming(_ rig: PhoneRig) {
        rig.churn.answer("GET library/resume", ["state": "ok", "items": [
            Fixture.resume("j1"), Fixture.resume("e1", series: "j3", upNext: true),
        ]])
    }

    @Test func continueWatchingIsSavedWithItsArtwork() async {
        let rig = PhoneRig(signedIn: household())
        resuming(rig)
        rig.churn.answer("GET library/images/j1", ["image": 1])
        await rig.model.start()
        await rig.model.widgetsSaved()
        let shelf = rig.widgets.load()
        #expect(shelf.inProgress.map(\.id) == ["j1"])
        #expect(shelf.upNext.map(\.id) == ["e1"])
        #expect(rig.widgets.hasImage(for: shelf.inProgress[0]))
        #expect(rig.widgetReloads.count == 1)
    }

    @Test func nothingChangedMeansNoRedraw() async {
        let rig = PhoneRig(signedIn: household())
        resuming(rig)
        await rig.model.start()
        await rig.model.widgetsSaved()
        await rig.model.refresh()
        await rig.model.widgetsSaved()
        #expect(rig.widgetReloads.count == 1)
    }

    @Test func anOfflineLaunchKeepsWhatTheWidgetsShow() async throws {
        let rig = PhoneRig(signedIn: household())
        let saved = TopShelfSnapshot(inProgress: [.init(id: "j2", title: "Paddington 2", subtitle: nil, progress: 0.5,
                                                        pageId: "j2", imageItemId: "j2", imageKind: "Backdrop")],
                                     upNext: [])
        try rig.widgets.save(saved)
        rig.churn.offline = true
        await rig.model.start()
        await rig.model.widgetsSaved()
        #expect(rig.widgets.load() == saved)
        #expect(rig.widgetReloads.count == 0)
    }

    @Test func whatIsOnItsWayIsSaved() async throws {
        let defaults = freshDefaults()
        var list = ArrivalList()
        list.add(try decode(Fixture.dune), at: .now)
        defaults.set(try JSONEncoder().encode(list), forKey: "arrivals.sam")
        let rig = PhoneRig(signedIn: household(), defaults: defaults)
        rig.churn.answer("GET activity", ["items": [Fixture.downloading(progress: 40)]])
        await rig.model.start()
        await rig.model.refreshDownloads()
        await rig.model.widgetsSaved()
        let saved = try #require(rig.widgets.loadOnItsWay())
        #expect(saved.items.map(\.key) == [Fixture.duneKey])
        #expect(saved.items.first?.stage == .downloading)
    }

    @Test func arrivedTitlesAreReadyToWatch() async throws {
        let defaults = freshDefaults()
        var list = ArrivalList()
        list.add(try decode(Fixture.dune), at: .now)
        defaults.set(try JSONEncoder().encode(list), forKey: "arrivals.sam")
        let rig = PhoneRig(signedIn: household(), defaults: defaults)
        rig.churn.answer("GET library", ["state": "ok", "items": StubChurn.library + [Fixture.duneInLibrary]])
        await rig.model.start()
        await rig.model.refreshDownloads()
        await rig.model.widgetsSaved()
        #expect(rig.widgets.load().ready.count == 1)
        #expect(rig.widgets.loadOnItsWay()?.items.map(\.stage) == [.ready])
    }

    @Test func signingOutEmptiesTheWidgets() async {
        let rig = PhoneRig(signedIn: household())
        resuming(rig)
        await rig.model.start()
        await rig.model.widgetsSaved()
        rig.model.signOut()
        await rig.model.widgetsSaved()
        #expect(rig.widgets.load() == .empty)
        #expect(rig.widgetReloads.count == 2)
    }
}
