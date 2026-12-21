import ChurnAPI
@testable import ChurnPlayback
import Foundation
import Testing

@Suite struct WebVTTTests {
    @Test func readsCuesWithAndWithoutHours() {
        let cues = WebVTT.parse("""
        WEBVTT

        1
        00:00:01.000 --> 00:00:02.500
        Hello.

        00:03.000 --> 00:04.000 line:90% align:center
        Two
        lines
        """)
        #expect(cues == [CaptionCue(start: 1, end: 2.5, text: "Hello."),
                         CaptionCue(start: 3, end: 4, text: "Two\nlines")])
    }

    @Test func dropsTagsAndDecodesEntities() {
        let cues = WebVTT.parse("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Ann><i>Fish &amp; chips</i> &lt;3</v>\n")
        #expect(cues.first?.text == "Fish & chips <3")
    }

    @Test func skipsNotesStylesAndBadTimings() {
        let cues = WebVTT.parse("""
        WEBVTT

        NOTE made by hand

        STYLE
        ::cue { color: yellow }

        00:00:05.000 --> 00:00:04.000
        Ends before it starts.

        nonsense --> also nonsense
        No.

        00:00:06,000 --> 00:00:07,000
        SRT-style commas.
        """)
        #expect(cues.map(\.text) == ["SRT-style commas."])
    }

    @Test func windowsLineEndingsAndOutOfOrderCues() {
        let cues = WebVTT.parse("WEBVTT\r\n\r\n00:00:09.000 --> 00:00:10.000\r\nLater\r\n\r\n00:00:01.000 --> 00:00:02.000\r\nEarlier\r\n")
        #expect(cues.map(\.text) == ["Earlier", "Later"])
    }
}

@Suite struct CaptionTrackTests {
    let track = CaptionTrack(cues: [
        CaptionCue(start: 1, end: 3, text: "A"),
        CaptionCue(start: 2, end: 4, text: "B"),
        CaptionCue(start: 10, end: 11, text: "C"),
    ])

    @Test func showsWhatIsOnScreen() {
        #expect(track.text(at: 0) == nil)
        #expect(track.text(at: 1) == "A")
        #expect(track.text(at: 2.5) == "A\nB")
        #expect(track.text(at: 3) == "B")
        #expect(track.text(at: 5) == nil)
        #expect(track.text(at: 10.5) == "C")
        #expect(track.text(at: 11) == nil)
    }

    @Test func anEmptyTrackShowsNothing() {
        #expect(CaptionTrack(cues: []).text(at: 3) == nil)
    }
}

@Suite struct CaptionStoreTests {
    let defaults: UserDefaults
    init() { defaults = UserDefaults(suiteName: "captions-\(UUID().uuidString)")! }

    @Test func remembersTheChoice() {
        let store = CaptionStore(defaults: defaults)
        store.save(CaptionSettings(on: true, language: "spa"))
        #expect(CaptionStore(defaults: defaults).load() == CaptionSettings(on: true, language: "spa"))
    }

    @Test func theSystemSettingDecidesUntilTheViewerChooses() {
        let store = CaptionStore(defaults: defaults)
        #expect(store.load(systemAlwaysOn: true).on)
        #expect(!store.load(systemAlwaysOn: false).on)
        store.save(CaptionSettings(on: false))
        #expect(!store.load(systemAlwaysOn: true).on)
    }

    @Test func aChoiceFollowsThePersonToTheirOtherDevices() {
        let cloud = InMemoryCloudValues()
        CaptionStore(defaults: defaults, cloud: cloud).save(CaptionSettings(on: true, language: "fra"))
        let otherDevice = UserDefaults(suiteName: "captions-\(UUID().uuidString)")!
        #expect(CaptionStore(defaults: otherDevice, cloud: cloud).load() == CaptionSettings(on: true, language: "fra"))
    }

    @Test func theLatestChoiceOnAnyDeviceWins() {
        let cloud = InMemoryCloudValues()
        let here = CaptionStore(defaults: defaults, cloud: cloud)
        here.save(CaptionSettings(on: true))
        let otherDevice = UserDefaults(suiteName: "captions-\(UUID().uuidString)")!
        CaptionStore(defaults: otherDevice, cloud: cloud).save(CaptionSettings(on: false))
        #expect(!here.load().on)
    }
}

@Suite struct CaptionPickTests {
    func track(_ index: Int, _ language: String?, _ title: String? = nil) throws -> PlaybackSubtitle {
        var json: [String: Any] = ["index": index, "url": "/s/\(index)"]
        json["language"] = language
        json["title"] = title
        return try JSONDecoder().decode(PlaybackSubtitle.self, from: JSONSerialization.data(withJSONObject: json))
    }

    @Test func languageCodesFromEitherStandard() {
        #expect(CaptionPick.code("eng") == "en")
        #expect(CaptionPick.code("en-US") == "en")
        #expect(CaptionPick.code("fre") == "fr")
        #expect(CaptionPick.code("ger") == "de")
        #expect(CaptionPick.code("spa") == "es")
        #expect(CaptionPick.code("und") == nil)
        #expect(CaptionPick.code("") == nil)
    }

    @Test func theChosenLanguageWins() throws {
        let tracks = [try track(2, "eng"), try track(3, "spa")]
        #expect(CaptionPick.best(tracks, wanted: "es", preferredLanguages: ["en-US"])?.index == 3)
    }

    @Test func thenTheDevicesLanguagesThenEnglish() throws {
        let tracks = [try track(2, "ger"), try track(3, "fre"), try track(4, "eng")]
        #expect(CaptionPick.best(tracks, wanted: nil, preferredLanguages: ["fr-CA", "de"])?.index == 3)
        #expect(CaptionPick.best(tracks, wanted: nil, preferredLanguages: ["ja"])?.index == 4)
    }

    @Test func closedCaptionsBeforeForcedAndPlain() throws {
        let tracks = [try track(2, "eng", "English (Forced)"), try track(3, "eng", "English"),
                      try track(4, "eng", "English SDH")]
        #expect(CaptionPick.best(tracks, wanted: nil, preferredLanguages: ["en"])?.index == 4)
    }

    @Test func forcedOnlyWhenNothingElse() throws {
        let tracks = [try track(2, "eng", "Forced")]
        #expect(CaptionPick.best(tracks, wanted: nil, preferredLanguages: ["en"])?.index == 2)
    }

    @Test func noMatchTakesTheFirstFullTrack() throws {
        let tracks = [try track(5, "jpn", "Forced"), try track(6, "kor"), try track(7, nil)]
        #expect(CaptionPick.best(tracks, wanted: nil, preferredLanguages: ["en"])?.index == 6)
        #expect(CaptionPick.best([PlaybackSubtitle](), wanted: nil, preferredLanguages: ["en"]) == nil)
    }
}
