import ChurnAPI
import SwiftUI

/// Everything Churn is getting, however it was started: what anyone
/// requested that isn't in the library yet, what's downloading, and what was
/// got on this iPhone, until it's ready (ChurnKit's ArrivalList, as on the TV).
struct OnItsWayView: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.screenLayout) private var layout
    let findSomething: () -> Void

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVGrid(columns: layout.gridColumns, spacing: layout.gridSpacing.down) {
                    ForEach(model.arrivals.items) { ArrivalCard(arrival: $0) }
                }
                .padding(.horizontal, layout.margin)
                .padding(.bottom, 24)
            }
            .overlay {
                if model.arrivals.items.isEmpty {
                    ContentUnavailableView {
                        Label("Nothing on Its Way", systemImage: "shippingbox")
                    } description: {
                        Text("Movies and shows you get appear here until they're ready to watch.")
                    } actions: {
                        Button("Find Something New", action: findSomething)
                            .buttonStyle(.glassProminent)
                            .tint(Brand.accent)
                            .foregroundStyle(Brand.onAccent)
                    }
                }
            }
            .refreshable {
                await model.refreshDownloads()
                await model.refresh()
            }
            .navigationTitle("On Its Way")
            .onChurnPage()
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { AccountMenu() }
            }
        }
    }
}

struct ArrivalCard: View {
    @Environment(PhoneModel.self) private var model
    let arrival: Arrival
    @State private var confirming = false

    var body: some View {
        let status = model.status(of: arrival)
        Button {
            if status.canRetry { confirming = true }
        } label: {
            PosterCard(url: model.image(arrival.imageUrl), title: arrival.title,
                       symbol: arrival.kind == .movie ? "film" : "tv", status: status) {
                status.text.foregroundStyle(status.tint)
            }
        }
        .buttonStyle(.plain)
        .hoverEffect(.highlight)
        .accessibilityElement(children: .combine)
        .confirmationDialog(Text(verbatim: arrival.title), isPresented: $confirming, titleVisibility: .visible) {
            Button("Try Again") { Task { await model.get(arrival.result) } }
        } message: {
            if case let .noCopy(detail?) = status { Text(verbatim: detail) }
            else if case let .failed(message) = status { Text(verbatim: message) }
        }
    }
}
