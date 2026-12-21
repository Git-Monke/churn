import AVFoundation
import ChurnAPI
import CoreGraphics
import Foundation
import Testing
@testable import Churn

/// The TV app's small pieces with decisions in them.
@Suite struct TVFormatTests {
    @Test func clockShowsHoursOnlyWhenThereAreSome() {
        #expect(Format.clock(198.5) == "3:18")
        #expect(Format.clock(0) == "0:00")
        #expect(Format.clock(4000) == "1:06:40")
    }

    @Test func durations() {
        #expect(Format.duration(minutes: 22) == "22 min")
        #expect(Format.duration(minutes: 106) == "1 hr, 46 min")
    }

    @Test func episodeNumbersNeedBoth() {
        #expect(Format.episode(29, 4) == "S29, E4")
        #expect(Format.episode(nil, 4) == nil)
        #expect(Format.episode(1, nil) == nil)
        #expect(Format.spokenEpisode(29, 4) == "Season 29, Episode 4")
        #expect(Format.spokenEpisode(nil, nil) == nil)
    }

    @Test func watchedPercentIsRoundedAndKeptBetween0And100() {
        #expect(Format.watched(percent: 42.6) == "43 percent watched")
        #expect(Format.watched(percent: -5) == "0 percent watched")
        #expect(Format.watched(percent: 140) == "100 percent watched")
    }

    @Test func factsLeaveOutWhatIsMissing() {
        #expect(Format.facts(year: 2016, runtimeMinutes: 116, rating: "PG-13") == "2016 · 1 hr, 56 min · PG-13")
        #expect(Format.facts(year: 2016, runtimeMinutes: 0) == "2016")
        #expect(Format.facts(year: nil, runtimeMinutes: nil) == "")
        #expect(Format.facts(year: nil, runtimeMinutes: 30, rating: "TV-MA") == "30 min · TV-MA")
    }

    @Test func emptyStringsBecomeNil() {
        #expect("".nilIfEmpty == nil)
        #expect("x".nilIfEmpty == "x")
    }
}

@Suite struct TVOnItsWayTests {
    @Test func timeLeftIsAtLeastAMinute() {
        #expect(Arrival.Status.left(5) == "1 min left")
        #expect(Arrival.Status.left(12 * 60) == "12 min left")
        #expect(Arrival.Status.left(3900) == "1 hr, 5 min left")
    }

    @Test func workingStatusesShowASpinner() {
        #expect(Arrival.Status.fetching(.finding).isWorking)
        #expect(Arrival.Status.importing.isWorking)
        #expect(Arrival.Status.starting.isWorking)
        #expect(!Arrival.Status.ready.isWorking)
        #expect(!Arrival.Status.downloading(progress: 0.5, secondsLeft: nil).isWorking)
        #expect(!Arrival.Status.noCopy(nil).isWorking)
        #expect(!Arrival.Status.waiting.isWorking)
    }
}

@Suite struct TVServiceNoteTests {
    @Test func notesForEachState() {
        #expect(serviceNote("ok", detail: "ignored") == nil)
        #expect(serviceNote("no_key", detail: nil)?.contains("TMDB key") == true)
        #expect(serviceNote("invalid_key", detail: nil)?.contains("refused") == true)
        #expect(serviceNote("unreachable", detail: "Radarr is asleep.") == "Radarr is asleep.")
        #expect(serviceNote("unreachable", detail: nil)?.contains("unreachable") == true)
    }
}

@Suite struct TVTopicTests {
    @Test func aKnownSubjectKeepsItsLookWithChurnsName() {
        let topic = Topic.of(LearnSubject(id: "space", label: "Outer space"))
        #expect(topic.symbol == "moon.stars.fill")
        #expect(topic.label == "Outer space")
        #expect(topic.colors == Topic.all.first { $0.id == "space" }?.colors)
    }

    @Test func anUnknownSubjectStillGetsATile() {
        let topic = Topic.of(LearnSubject(id: "knitting", label: "Knitting"))
        #expect(topic.symbol == "sparkles")
        #expect(topic.label == "Knitting")
        #expect(topic.subject == LearnSubject(id: "knitting", label: "Knitting"))
    }

    @Test func subjectsAreUnique() {
        #expect(Set(Topic.all.map(\.id)).count == Topic.all.count)
    }

    private func rows(_ ids: [String]) throws -> [DiscoverRow] {
        let json = "[" + ids.map { #"{"id":"\#($0)","title":"\#($0)","results":[]}"# }.joined(separator: ",") + "]"
        return try JSONDecoder().decode([DiscoverRow].self, from: Data(json.utf8))
    }

    @Test func learnSitsJustBelowTrending() throws {
        let split = rowsAroundLearn(try rows(["trending", "popular", "list:1"]))
        #expect(split.above.map(\.id) == ["trending"])
        #expect(split.below.map(\.id) == ["popular", "list:1"])
    }

    @Test func withoutTrendingLearnComesFirst() throws {
        let split = rowsAroundLearn(try rows(["popular"]))
        #expect(split.above.isEmpty)
        #expect(split.below.map(\.id) == ["popular"])
    }
}

@MainActor
@Suite struct TVCaptionLabelTests {
    private func track(_ index: Int, title: String?, language: String?) throws -> PlaybackSubtitle {
        var json: [String: Any] = ["index": index, "url": "/subtitles/\(index)"]
        if let title { json["title"] = title }
        if let language { json["language"] = language }
        return try decode(PlaybackSubtitle.self, json)
    }

    @Test func aTitledTrackUsesItsTitle() throws {
        #expect(CaptionsDriver.label(try track(2, title: "English SDH", language: "eng")) == "English SDH")
    }

    @Test func anUntitledTrackUsesItsLanguage() throws {
        let expected = Locale.current.localizedString(forLanguageCode: "es")
        #expect(CaptionsDriver.label(try track(3, title: "", language: "spa")) == expected)
        #expect(CaptionsDriver.label(try track(4, title: nil, language: "fre")) == Locale.current.localizedString(forLanguageCode: "fr"))
    }

    @Test func aTrackWithNeitherIsNumbered() throws {
        #expect(CaptionsDriver.label(try track(7, title: nil, language: nil)) == "Track 7")
        #expect(CaptionsDriver.label(try track(8, title: nil, language: "und")) == "Track 8")
    }
}

@MainActor
@Suite struct TVPlayerTests {
    private func image(gray: UInt8) -> CGImage {
        let context = CGContext(data: nil, width: 8, height: 8, bitsPerComponent: 8, bytesPerRow: 32,
                                space: CGColorSpaceCreateDeviceRGB(),
                                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        let level = CGFloat(gray) / 255
        context.setFillColor(red: level, green: level, blue: level, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: 8, height: 8))
        return context.makeImage()!
    }

    @Test func nearlyBlackPicturesAreSkippedForChapters() {
        #expect(PlayerSession.isNearlyBlack(image(gray: 0)))
        #expect(PlayerSession.isNearlyBlack(image(gray: 10)))
        #expect(!PlayerSession.isNearlyBlack(image(gray: 40)))
        #expect(!PlayerSession.isNearlyBlack(image(gray: 255)))
    }

    private func playback(_ extra: [String: Any]) throws -> PlaybackItem {
        let base: [String: Any] = ["id": "e1", "name": "Pasta", "type": "Episode", "streamUrl": "/s.m3u8",
                                   "playbackMethod": "hls", "quality": "max", "subtitles": [] as [Any]]
        return try decode(PlaybackItem.self, base.merging(extra) { $1 })
    }

    @Test func anEpisodeIsTitledWithItsShowAndNumber() async throws {
        let item = try playback(["seriesName": "The Bear", "seasonNumber": 2, "episodeNumber": 2,
                                 "overview": "Lunch rush."])
        let metadata = PlayerSession.metadata(for: item, movies: [])
        var values: [AVMetadataIdentifier: String] = [:]
        for entry in metadata {
            if let id = entry.identifier { values[id] = try await entry.load(.stringValue) }
        }
        #expect(values[.commonIdentifierTitle] == "Pasta")
        #expect(values[.iTunesMetadataTrackSubTitle] == "The Bear · S2, E2")
        #expect(values[.commonIdentifierDescription] == "Lunch rush.")
    }

    @Test func movieMetadataUsesTheMatchingLibraryYear() async throws {
        let title = "The Muppet Christmas Carol"
        let item = try playback(["name": title, "type": "Movie"])
        let fixtures: [[String: Any]] = [
            ["id": "other", "name": title, "type": "Movie", "year": 2019],
            ["id": "e1", "name": title, "type": "Movie", "year": 1992],
        ]
        let movies: [ChurnAPI.LibraryItem] = try decode(fixtures)
        let metadata = PlayerSession.metadata(for: item, movies: movies)
        let dates = metadata.filter { $0.identifier == .commonIdentifierCreationDate }
        #expect(dates.count == 1)
        let date = try #require(dates.first)
        let value = try await date.load(.stringValue)
        #expect(value == "1992")
        #expect(!metadata.contains { $0.identifier == .iTunesMetadataTrackSubTitle })
    }

    @Test func aMovieWithoutAYearOmitsEmptyMetadata() throws {
        let item = try playback(["name": "The Muppet Christmas Carol", "type": "Movie", "overview": ""])
        let ids = PlayerSession.metadata(for: item, movies: []).compactMap(\.identifier)
        #expect(ids == [.commonIdentifierTitle])
    }
}

@MainActor
@Suite struct TVQRCodeTests {
    @Test func theApprovalLinkBecomesACode() throws {
        let image = try #require(QRCode.image(for: "https://churn.test/pair/ABC123"))
        #expect(image.size.width > 20)
        #expect(image.size.width == image.size.height)
    }
}
