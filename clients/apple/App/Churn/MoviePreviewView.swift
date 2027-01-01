import ChurnAPI
import SwiftUI

/// A movie the household doesn't have yet, before anything downloads: its
/// poster with Download under it, its story, then its series and more like it.
struct MoviePreviewView: View {
    @Environment(AppModel.self) private var model
    let result: SearchResult
    @State private var similar: [SearchResult] = []
    @State private var collection: CollectionResponse.Collection?
    @State private var oneTimeQuality: DownloadQuality?
    @State private var confirming = false

    private var name: String {
        [result.title, result.year.map(String.init)].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 56) {
                HStack(alignment: .top, spacing: 60) {
                    VStack(alignment: .leading, spacing: 28) {
                        Artwork(url: result.imageUrl.flatMap { model.client?.resolve($0) }, symbol: "film",
                                width: CardSize.posterWidth * 1.4, height: CardSize.posterHeight * 1.4)
                        action
                    }
                    .frame(width: CardSize.posterWidth * 1.4)
                    VStack(alignment: .leading, spacing: 20) {
                        Text(verbatim: result.title).font(.system(size: 56, weight: .bold))
                        if let year = result.year {
                            Text(verbatim: String(year)).font(.callout).foregroundStyle(.secondary)
                        }
                        if let overview = result.overview, !overview.isEmpty {
                            Text(verbatim: overview).font(.body).lineLimit(6)
                                .frame(maxWidth: 1100, alignment: .leading)
                        }
                    }
                }
                if let collection {
                    TitleShelf(title: Text(verbatim: collection.name), results: collection.results)
                }
                TitleShelf("More like this", results: similar)
            }
        }
        .task(id: result.key) {
            guard let tmdbId = result.tmdbId, let client = model.client else { return }
            async let s = client.similar(tmdbId: tmdbId)
            async let c = client.collection(tmdbId: tmdbId)
            similar = ((try? await s)?.results ?? []).filter { $0.key != result.key }
            collection = (try? await c)?.collection
        }
        .watchesDownloads()
        .confirmationDialog(Text("Download \(name)?"), isPresented: $confirming, titleVisibility: .visible) {
            Button("Download") { [oneTimeQuality] in Task { await model.get(result, quality: oneTimeQuality) } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Churn downloads a copy to your library. Follow it in On its way on Home; it moves to your library when it's ready.")
        }
    }

    /// Download, how far a download has got, or the library's page once it's here.
    @ViewBuilder private var action: some View {
        let status = model.requestStatus(for: result)
        if let item = model.library.item(for: result) {
            NavigationLink(value: item) {
                Label("Open in your library", systemImage: "play.fill")
            }
        } else if let status, !status.canRetry {
            VStack(alignment: .leading, spacing: 8) {
                status.text.font(.callout)
                ArrivalProgress(status: status)
            }
        } else if model.canRequest(result) {
            Button { oneTimeQuality = nil; confirming = true } label: {
                Label(status == nil ? "Download" : "Try again", systemImage: "arrow.down.circle.fill")
            }
            .downloadOptions { oneTimeQuality = $0; confirming = true }
        } else if result.inLibrary == true {
            Text("Requested").font(.callout).foregroundStyle(.secondary)
        }
    }
}
