import ActivityKit
import ChurnAPI
import SwiftUI
import WidgetKit

@main
struct ChurnWidgets: WidgetBundle {
    var body: some Widget {
        OnItsWayLiveActivity()
        ContinueWatchingWidget()
        OnItsWayWidget()
    }
}

struct OnItsWayLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: OnItsWayAttributes.self) { context in
            LockScreenView(summary: context.state)
                .activityBackgroundTint(Palette.night)
                .activitySystemActionForegroundColor(Palette.peach)
                .widgetURL(URL(string: "churn://on-its-way"))
        } dynamicIsland: { context in
            let summary = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    StageIcon(stage: summary.lead?.stage).font(.title2).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    if let lead = summary.lead { TimeLeft(item: lead).font(.headline).padding(.trailing, 4) }
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(verbatim: summary.lead?.title ?? "").font(.headline).lineLimit(1)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 6) {
                        if let lead = summary.lead { Bar(item: lead) }
                        if summary.items.count + summary.more > 1 {
                            Text("\(summary.items.count + summary.more - 1) more on the way")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            } compactLeading: {
                StageIcon(stage: summary.lead?.stage)
            } compactTrailing: {
                Ring(item: summary.lead)
            } minimal: {
                Ring(item: summary.lead)
            }
            .keylineTint(Palette.peach)
            .widgetURL(URL(string: "churn://on-its-way"))
        }
    }
}

/// The Lock Screen: up to three titles, nearest to done first.
private struct LockScreenView: View {
    let summary: OnItsWaySummary

    private var allReady: Bool { summary.items.allSatisfy { $0.stage == .ready } }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: "Churn").font(.headline.weight(.heavy)).foregroundStyle(Palette.peach)
                Spacer()
                Text(allReady ? "Ready to Watch" : "On Its Way")
                    .font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
            }
            ForEach(summary.items) { item in
                VStack(alignment: .leading, spacing: 5) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(verbatim: item.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                        Spacer(minLength: 8)
                        TimeLeft(item: item).font(.subheadline).foregroundStyle(.secondary)
                    }
                    if item.stage == .downloading || item.stage == .importing { Bar(item: item) }
                }
            }
            if summary.more > 0 {
                Text("and \(summary.more) more").font(.caption).foregroundStyle(.secondary)
            }
        }
        .foregroundStyle(.white)
        .padding(16)
    }
}
