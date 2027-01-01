import Foundation
import Testing
@testable import ChurnAPI

@Suite struct DownloadQualityTests {
    private func results(_ quality: String?, count: Int = 1) throws -> ReleaseList {
        let groups = [3, 2].map { tier in
            ["tier": tier, "label": "quality", "releases": [
                ["id": "tier-\(tier)", "title": "Example HEVC", "seeders": 20,
                 "sizeBytes": tier * 1_000_000, "canGrab": true, "mappedEpisodeCount": count] as [String: Any]
            ]] as [String: Any]
        }
        var json: [String: Any] = ["state": "ready", "groups": groups]
        json["downloadQuality"] = quality
        return try JSONDecoder().decode(ReleaseList.self, from: JSONSerialization.data(withJSONObject: json))
    }

    @Test func saveSpacePrefersHDOn4K() throws {
        let list = try results("saveSpace")
        #expect(list.best()?.id == "tier-2")
        #expect(list.bestEpisode()?.id == "tier-2")
        #expect(try results("saveSpace", count: 9).bestWholeSeason(season: 1, episodeCount: 9)?.id == "tier-2")
    }

    @Test func oneTimeChoiceLeavesTheHouseholdAlone() throws {
        let list = try results("saveSpace", count: 9)
        #expect(list.bestWholeSeason(season: 1, episodeCount: 9, quality: .bestQuality)?.id == "tier-3")
        #expect(list.best(quality: .bestQuality)?.id == "tier-3")
        #expect(list.bestWholeSeason(season: 1, episodeCount: 9)?.id == "tier-2")
    }

    @Test func bestQualityPrefers4KOnHD() throws {
        #expect(try results("bestQuality").best(screen4K: false)?.id == "tier-3")
    }

    @Test func automaticUsesTheDisplayEvenWithOlderServers() throws {
        for mode in [nil, "automatic", "futureChoice"] {
            let list = try results(mode)
            #expect(list.best(screen4K: true)?.id == "tier-3")
            #expect(list.best(screen4K: false)?.id == "tier-2")
        }
    }
}
