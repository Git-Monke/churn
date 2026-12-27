import ChurnAPI
import SwiftUI

// On its way: what this person asked for on this Apple TV, until they watch
// it (ChurnAPI's Arrivals.swift). A row at the top of Home, a line on each
// poster, and a banner when something becomes ready.

extension Arrival.Status {
    /// One line for under a poster.
    var text: Text {
        switch self {
        case .fetching(.requesting): Text("Requesting…")
        case .fetching(.finding): Text("Finding a copy…")
        case .fetching(.starting): Text("Starting the download…")
        case let .downloading(progress, secondsLeft):
            if let secondsLeft, secondsLeft > 0 {
                Text("\(progress.formatted(.percent.precision(.fractionLength(0)))) · \(Self.left(secondsLeft))")
            } else {
                Text("Downloading \(progress.formatted(.percent.precision(.fractionLength(0))))")
            }
        case .waiting: Text("Waiting to download")
        case .importing: Text("Adding to your library…")
        case .attention: Text("The download needs attention in Churn")
        case .starting: Text("Download starting")
        case .notStarted: Text("Not downloading yet. Press to download.")
        case .requested: Text("Requested. Choose seasons in Churn on the web.")
        case .noCopy: Text("No copy found yet. Press to try again.")
        case .failed: Text("Didn't work. Press to try again.")
        case .ready: Text("Ready to watch")
        }
    }

    /// "12 min left", "1 hr, 5 min left".
    static func left(_ seconds: Int) -> String {
        let shown = seconds < 60 ? Duration.seconds(60) : Duration.seconds(seconds)
        let units: Set<Duration.UnitsFormatStyle.Unit> = seconds >= 3600 ? [.hours, .minutes] : [.minutes]
        let amount = shown.formatted(.units(allowed: units, width: .abbreviated))
        return String(localized: "\(amount) left", comment: "Time left in a download, e.g. 12 min left")
    }

    var isWorking: Bool {
        switch self {
        case .fetching, .importing, .starting: true
        default: false
        }
    }
}

/// Over a poster: a bar while downloading, a spinner while the app or Churn
/// is busy with it.
struct ArrivalProgress: View {
    let status: Arrival.Status?

    var body: some View {
        switch status {
        case let .downloading(progress, _)?:
            ProgressView(value: progress).padding(16)
        case let status? where status.isWorking:
            ProgressView().padding(20).frame(maxWidth: .infinity, alignment: .trailing)
        case .ready?:
            Image(systemName: "checkmark.circle.fill").font(.title2).foregroundStyle(.green)
                .padding(16).frame(maxWidth: .infinity, alignment: .trailing)
        default:
            EmptyView()
        }
    }
}

/// The row at the top of Home.
struct OnItsWayShelf: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        // Ready first, then the newest asked for.
        let all = model.arrivals.items
        let items = all.filter { $0.readyAt != nil } + all.filter { $0.readyAt == nil }
        // Always on Home, so there is a way to get something new from here.
        Shelf(items.isEmpty ? "Get something new" : "On its way") {
            ForEach(items) { ArrivalCard(arrival: $0) }
            FindSomethingNewCard()
        }
        .watchesDownloads()
    }
}

/// The last card in On its way: opens Search, ready to type or dictate.
struct FindSomethingNewCard: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Button { model.showSearch() } label: {
            FindSomethingNewLabel()
                .accessibilityElement(children: .combine)
                .accessibilityHint(Text("Opens Search"))
        }
        .buttonStyle(.borderless)
    }
}

struct FindSomethingNewLabel: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            RoundedRectangle(cornerRadius: 12)
                .fill(.regularMaterial)
                .frame(width: CardSize.posterWidth, height: CardSize.posterHeight)
                .overlay {
                    Image(systemName: "magnifyingglass").font(.system(size: 72)).foregroundStyle(.secondary)
                }
                .clipShape(RoundedRectangle(cornerRadius: 12))
                // Lift the whole tile when focused, as posters do, not the symbol.
                .hoverEffect(.highlight)
            ShelfTitleLabel(title: String(localized: "Find something new"))
            Text("Search, or ask Siri").font(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
        .frame(width: CardSize.posterWidth, alignment: .leading)
    }
}

/// Something asked for: its page once it has arrived; otherwise how far it
/// has got, and another try when the last one didn't work.
struct ArrivalCard: View {
    @Environment(AppModel.self) private var model
    let arrival: Arrival

    var body: some View {
        let status = model.status(of: arrival)
        if let item = model.library.item(for: arrival) {
            NavigationLink(value: item) { label(status) }
                .buttonStyle(.borderless)
                .focusedValue(\.shelfBackdrop, model.imageURL(item.id, .backdrop, width: 1920))
        } else {
            Button {
                if status.canRetry { Task { await model.get(arrival.result) } }
            } label: { label(status) }
                .buttonStyle(.borderless)
        }
    }

    private func label(_ status: Arrival.Status) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Artwork(url: arrival.imageUrl.flatMap { model.client?.resolve($0) },
                    symbol: arrival.kind == .movie ? "film" : "tv",
                    width: CardSize.posterWidth, height: CardSize.posterHeight)
                .overlay(alignment: .bottom) { ArrivalProgress(status: status) }
            ShelfTitleLabel(title: arrival.title)
            status.text.font(.caption).foregroundStyle(status == .ready ? .primary : .secondary)
                .lineLimit(2).fixedSize(horizontal: false, vertical: true)
        }
        .frame(width: CardSize.posterWidth, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// "Dune is ready to watch", over whatever is showing, for a few seconds.
/// It takes no focus: the title is first in On its way on Home.
struct ArrivalBanner: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack {
            if let arrival = model.justArrived {
                HStack(spacing: 20) {
                    Image(systemName: "checkmark.circle.fill").font(.title2).foregroundStyle(.green)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: arrival.title).font(.headline)
                        Text("Ready to watch. It's first in On its way on Home.")
                            .font(.callout).foregroundStyle(.secondary)
                    }
                }
                .padding(.horizontal, 36)
                .padding(.vertical, 24)
                .background(.regularMaterial, in: .capsule)
                // Below the tab bar.
                .padding(.top, 170)
                .transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
                .task(id: arrival.key) {
                    try? await Task.sleep(for: .seconds(8))
                    withAnimation(.easeOut(duration: 0.4)) { model.justArrived = nil }
                }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.updatesFrequently)
            }
            Spacer()
        }
        .animation(reduceMotion ? .easeInOut(duration: 0.3) : .spring(response: 0.5, dampingFraction: 1), value: model.justArrived)
        .allowsHitTesting(false)
        .focusable(false)
    }
}
