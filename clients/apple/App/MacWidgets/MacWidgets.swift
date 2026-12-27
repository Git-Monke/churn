import SwiftUI
import WidgetKit

/// The Mac's widgets: the same Continue Watching and On Its Way as the
/// iPhone's (HomeWidgets.swift), on the desktop and in Notification Center.
@main
struct ChurnMacWidgets: WidgetBundle {
    var body: some Widget {
        ContinueWatchingWidget()
        OnItsWayWidget()
    }
}
