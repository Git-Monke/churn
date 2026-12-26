import ChurnAPI
import SwiftUI
import WidgetKit

// What the Live Activity and the widgets share, on iPhone, iPad and Mac.

/// Churn's colours: the wordmark's peach on a warm near-black.
enum Palette {
    static let peach = Color(red: 1.0, green: 0.878, blue: 0.761)
    static let night = Color(red: 0.067, green: 0.067, blue: 0.067)
}

struct StageIcon: View {
    let stage: OnItsWaySummary.Item.Stage?

    var body: some View {
        Image(systemName: stage == .ready ? "play.circle.fill" : "arrow.down.circle.fill")
            .foregroundStyle(Palette.peach)
            .accessibilityHidden(true)
    }
}

/// The time left while downloading, otherwise what is happening.
struct TimeLeft: View {
    let item: OnItsWaySummary.Item
    var compact = false
    /// Says when it will be ready instead of counting down: a widget's
    /// countdown fills its width and reads as a clock.
    var readyBy = false

    var body: some View {
        switch item.stage {
        case .downloading:
            if readyBy, let finishes = item.finishes, finishes > .now {
                Text("Ready by \(finishes, style: .time)")
            } else if let finishes = item.finishes, finishes > .now {
                Text(timerInterval: Date.now...finishes, countsDown: true)
                    .monospacedDigit()
                    .multilineTextAlignment(.trailing)
            } else if let progress = item.progress {
                Text(progress, format: .percent.precision(.fractionLength(0))).monospacedDigit()
            }
        case .importing: Text(compact ? "Almost" : "Almost ready")
        case .waiting: Text(compact ? "Queued" : "Waiting to start")
        case .finding: Text(compact ? "Finding" : "Finding a copy")
        case .ready: Text(compact ? "Ready" : "Ready to watch").foregroundStyle(Palette.peach)
        }
    }
}

/// The Dynamic Island's compact and minimal view: a ring that fills on its
/// own while downloading, otherwise a word or an icon.
struct Ring: View {
    let item: OnItsWaySummary.Item?

    var body: some View {
        if let item, item.stage == .downloading, let started = item.started, let finishes = item.finishes,
           started < finishes {
            ProgressView(timerInterval: started...finishes, countsDown: false) {
                EmptyView()
            } currentValueLabel: {
                EmptyView()
            }
            .progressViewStyle(.circular)
            .tint(Palette.peach)
        } else if let item, item.stage != .downloading {
            TimeLeft(item: item, compact: true).font(.caption2.weight(.semibold)).lineLimit(1)
        } else {
            StageIcon(stage: item?.stage)
        }
    }
}

/// Fills on its own from the estimated start and finish; otherwise shows
/// the last known progress.
struct Bar: View {
    let item: OnItsWaySummary.Item

    var body: some View {
        Group {
            if let started = item.started, let finishes = item.finishes, started < finishes {
                ProgressView(timerInterval: started...finishes, countsDown: false) {
                    EmptyView()
                } currentValueLabel: {
                    EmptyView()
                }
            } else {
                ProgressView(value: item.progress ?? 0)
            }
        }
        .progressViewStyle(.linear)
        .tint(Palette.peach)
    }
}
