import ChurnAPI
import SwiftUI

/// The default lives on this Churn, alongside the household's library.
struct DownloadQualitySection: View {
    let client: ChurnClient
    @State private var quality: DownloadQuality?
    @State private var saving = false
    @State private var failed = false
    @State private var unsupported = false
    @Environment(\.scenePhase) private var phase

    var body: some View {
        Section {
            if let quality {
                Picker("Download Quality", selection: Binding(get: { quality }, set: save)) {
                    Text("Automatic").tag(DownloadQuality.automatic)
                    Text("Save Space").tag(DownloadQuality.saveSpace)
                    Text("Best Quality").tag(DownloadQuality.bestQuality)
                }
                .disabled(saving)
                .accessibilityIdentifier("householdQuality")
            }
            if quality == nil && !failed && !unsupported {
                LabeledContent("Download Quality") { ProgressView() }
            }
            if failed {
                Button("Retry Download Quality") { Task { await load() } }
            }
        } header: {
            if quality != nil || failed { Text("Household") }
        } footer: {
            if failed {
                Text("Couldn’t sync download quality with Churn.")
            } else if let quality {
                switch quality {
                case .automatic: Text("Matches this display. 4K usually uses more space than 1080p.")
                case .saveSpace: Text("Prefers 1080p for everyone, even on a 4K display.")
                case .bestQuality: Text("Prefers 4K for everyone when available. Uses more space.")
                }
            }
        }
        .task(id: client) { await load() }
        .onChange(of: phase) { _, state in
            if state == .active { Task { await load() } }
        }
    }

    private func load() async {
        guard !saving else { return }
        do {
            let value = try await client.downloadQuality()
            guard !Task.isCancelled, !saving else { return }
            unsupported = false
            quality = value
            failed = false
        } catch ChurnError.http(404, _, _), ChurnError.http(403, _, _) {
            // Older servers and installations without downloads have no setting.
            unsupported = true
            quality = nil
            failed = false
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }

    private func save(_ value: DownloadQuality) {
        guard !saving, value != quality else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                quality = try await client.setDownloadQuality(value)
                failed = false
            } catch { failed = true }
        }
    }
}

struct SeasonEstimateRefresh: ViewModifier {
    let getting: ShowGetting
    let season: Int?
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content.onChange(of: phase) { _, state in
            if state == .active, let season { Task { await getting.prepare(season: season) } }
        }
    }
}

extension View {
    /// A long press or secondary click changes this request only.
    func downloadOptions(_ start: @escaping @MainActor (DownloadQuality) async -> Void) -> some View {
        contextMenu {
            Button("Prefer 1080p This Time", systemImage: "arrow.down.circle") {
                Task { await start(.saveSpace) }
            }
            Button("Prefer 4K This Time", systemImage: "arrow.down.circle") {
                Task { await start(.bestQuality) }
            }
        }
    }
}
