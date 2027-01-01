import Foundation

/// A preference, never a requirement. The existing playback and availability
/// checks still decide whether a particular copy is suitable.
public enum DownloadQuality: String, Codable, CaseIterable, Sendable {
    case automatic, saveSpace, bestQuality

    public func prefers4K(screen4K: Bool) -> Bool {
        switch self {
        case .automatic: screen4K
        case .saveSpace: false
        case .bestQuality: true
        }
    }
}

private struct HouseholdQuality: Codable {
    let downloadQuality: DownloadQuality
}

public extension ChurnClient {
    func downloadQuality() async throws -> DownloadQuality {
        let answer: HouseholdQuality = try await send(request(url("settings/download-quality")))
        return answer.downloadQuality
    }

    func setDownloadQuality(_ value: DownloadQuality) async throws -> DownloadQuality {
        let body = HouseholdQuality(downloadQuality: value)
        let answer: HouseholdQuality = try await send(request(url("settings/download-quality"), method: "PUT", body: body))
        return answer.downloadQuality
    }
}
