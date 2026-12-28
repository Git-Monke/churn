import ChurnAPI
import SwiftUI

/// A movie the household doesn't have yet, before anything downloads: its
/// poster with Download under it, its story, then its series and more like it.
struct MoviePreviewPage: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.discoverMetrics) private var metrics
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
    #endif
    let result: SearchResult
    @State private var similar: [SearchResult] = []
    @State private var collection: CollectionResponse.Collection?

    private var wide: Bool {
        #if os(iOS)
        sizeClass == .regular
        #else
        true
        #endif
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: metrics.spacing) {
                header.padding(.horizontal, metrics.margin)
                if let collection {
                    TitleRow(title: Text(verbatim: collection.name), results: collection.results)
                }
                TitleRow("More Like This", results: similar)
            }
            .padding(.vertical, 16)
        }
        .navigationTitle(Text(verbatim: result.title))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .task(id: result.key) {
            guard let tmdbId = result.tmdbId, let client = model.client else { return }
            async let s = client.similar(tmdbId: tmdbId)
            async let c = client.collection(tmdbId: tmdbId)
            similar = ((try? await s)?.results ?? []).filter { $0.key != result.key }
            collection = (try? await c)?.collection
        }
        .watchesDownloads()
    }

    @ViewBuilder private var header: some View {
        if wide {
            HStack(alignment: .top, spacing: 24) {
                posterAndAction.frame(width: 220)
                facts
            }
        } else {
            VStack(alignment: .leading, spacing: 16) {
                posterAndAction.frame(width: 200).frame(maxWidth: .infinity)
                facts
            }
        }
    }

    /// The poster, with Download right under it.
    private var posterAndAction: some View {
        VStack(spacing: 12) {
            Poster(url: model.image(result.imageUrl), title: result.title, symbol: "film")
                .clipShape(.rect(cornerRadius: 12))
            GetMovieButton(result: result)
        }
    }

    private var facts: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(verbatim: result.title).font(.largeTitle.bold())
                .accessibilityAddTraits(.isHeader)
            if let year = result.year {
                Text(verbatim: String(year)).font(.subheadline).foregroundStyle(.secondary)
            }
            if let overview = result.overview, !overview.isEmpty {
                Text(verbatim: overview).font(.callout)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: 560, alignment: .leading)
    }
}

/// The page's own action: Download, how far a download has got, or the
/// library's page once it's here.
struct GetMovieButton: View {
    @Environment(PhoneModel.self) private var model
    let result: SearchResult
    @State private var asked = 0

    var body: some View {
        let status = model.status(of: result)
        if let item = model.library.item(for: result) {
            NavigationLink(value: Page.title(item)) {
                Label("Open in Your Library", systemImage: "play.fill")
                    .foregroundStyle(Brand.onAccent)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .tint(Brand.accent)
        } else if let status, !status.canRetry {
            status.text.font(.callout).foregroundStyle(status.tint)
                .multilineTextAlignment(.center)
        } else if model.canGet(result) {
            Button {
                asked += 1
                Task { await model.get(result) }
            } label: {
                Label(status == nil ? "Download" : "Try Again", systemImage: "arrow.down.circle.fill")
                    .foregroundStyle(Brand.onAccent)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .tint(Brand.accent)
            .sensoryFeedback(.success, trigger: asked)
            .downloadOptions { await model.get(result, quality: $0) }
            Text("Churn downloads this movie to your library.")
                .font(.footnote).foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        } else if result.inLibrary == true {
            Text("Requested").font(.callout).foregroundStyle(.secondary)
        }
    }
}
