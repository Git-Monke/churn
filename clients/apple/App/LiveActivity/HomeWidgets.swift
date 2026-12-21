import ChurnAPI
import ImageIO
import SwiftUI
import WidgetKit
#if canImport(UIKit)
import UIKit
typealias PlatformImage = UIImage
#else
import AppKit
typealias PlatformImage = NSImage
#endif

// The widgets, Continue Watching and On Its Way, on the iPhone and iPad's
// Home Screen and the Mac's desktop. A widget can't sign in to Churn, so the
// app saves what to show, and the artwork, in the App Group (TopShelfStore's
// Widgets folder) and asks WidgetKit to redraw.

/// What the widgets show, read from the files the app saves.
struct ShelfEntry: TimelineEntry {
    let date: Date
    let shelf: TopShelfSnapshot
    let onItsWay: OnItsWaySummary?
    /// Artwork, decoded small, by entry id.
    let images: [String: PlatformImage]

    static func load() -> ShelfEntry {
        guard let store = TopShelfStore.shared(TopShelfStore.widgetsFolder) else {
            return ShelfEntry(date: .now, shelf: .empty, onItsWay: nil, images: [:])
        }
        let shelf = store.load()
        var images: [String: PlatformImage] = [:]
        for entry in shelf.entries.prefix(4) where store.hasImage(for: entry) {
            images[entry.id] = downsampled(store.imageFile(for: entry), maxPixels: 700)
        }
        return ShelfEntry(date: .now, shelf: shelf, onItsWay: store.loadOnItsWay(), images: images)
    }

    /// Small enough for a widget's memory, however big the file.
    private static func downsampled(_ url: URL, maxPixels: Int) -> PlatformImage? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                       kCGImageSourceCreateThumbnailWithTransform: true,
                       kCGImageSourceThumbnailMaxPixelSize: maxPixels] as CFDictionary
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { return nil }
        #if canImport(UIKit)
        return UIImage(cgImage: image)
        #else
        return NSImage(cgImage: image, size: .zero)
        #endif
    }

    /// For the widget gallery, before anything is saved.
    static let sample = ShelfEntry(
        date: .now,
        shelf: TopShelfSnapshot(
            inProgress: [.init(id: "a", title: "Arrival", subtitle: nil, progress: 0.4, pageId: "a",
                               imageItemId: "a", imageKind: "Backdrop")],
            upNext: [.init(id: "b", title: "The Bear", subtitle: "S2, E5 · Forks", progress: nil, pageId: "b",
                           imageItemId: "b", imageKind: "Primary")]),
        onItsWay: OnItsWaySummary(items: [
            .init(key: "1", title: "Dune: Part Two", stage: .downloading, progress: 0.6,
                  finishes: .now.addingTimeInterval(20 * 60), started: .now.addingTimeInterval(-30 * 60)),
            .init(key: "2", title: "Paddington 2", stage: .waiting),
        ]),
        images: [:])
}

struct ShelfProvider: TimelineProvider {
    func placeholder(in context: Context) -> ShelfEntry { .sample }

    func getSnapshot(in context: Context, completion: @escaping (ShelfEntry) -> Void) {
        let entry = ShelfEntry.load()
        let empty = entry.shelf.isEmpty && entry.onItsWay == nil
        completion(context.isPreview && empty ? .sample : entry)
    }

    // The app asks for a redraw whenever what it saved changes; the bars of
    // downloads move on their own in between.
    func getTimeline(in context: Context, completion: @escaping (Timeline<ShelfEntry>) -> Void) {
        completion(Timeline(entries: [.load()], policy: .never))
    }
}

// MARK: Continue Watching

struct ContinueWatchingWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "ContinueWatching", provider: ShelfProvider()) { entry in
            ContinueWatchingView(entry: entry)
                .containerBackground(Palette.night, for: .widget)
        }
        .configurationDisplayName("Continue Watching")
        .description("What you're watching, what's next, and what's ready to watch.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
        .contentMarginsDisabled()
    }
}

private struct ContinueWatchingView: View {
    let entry: ShelfEntry
    @Environment(\.widgetFamily) private var family

    private var tiles: [TopShelfSnapshot.Entry] {
        Array(entry.shelf.entries.prefix(family == .systemLarge ? 4 : family == .systemMedium ? 2 : 1))
    }

    var body: some View {
        if tiles.isEmpty {
            Empty(text: "Nothing to continue", hint: "Start something in Churn and it shows here.")
        } else if family == .systemSmall, let only = tiles.first {
            Tile(entry: only, label: label(only), image: entry.images[only.id])
                .widgetURL(DeepLink.title(itemId: only.pageId).url)
        } else {
            // Two across; the large widget has two rows.
            let rows = stride(from: 0, to: tiles.count, by: 2).map { Array(tiles[$0..<min($0 + 2, tiles.count)]) }
            VStack(spacing: 8) {
                ForEach(rows, id: \.first?.id) { row in
                    HStack(spacing: 8) {
                        ForEach(row) { tile in
                            Link(destination: DeepLink.title(itemId: tile.pageId).url) {
                                Tile(entry: tile, label: label(tile), image: entry.images[tile.id])
                                    .clipShape(ContainerRelativeShape())
                            }
                        }
                    }
                }
            }
            .padding(8)
        }
    }

    private func label(_ tile: TopShelfSnapshot.Entry) -> LocalizedStringKey {
        if entry.shelf.ready.contains(where: { $0.id == tile.id }) { return "Ready to watch" }
        return tile.progress == nil ? "Up next" : "Continue"
    }
}

/// A title's wide picture, with what it is over the bottom.
private struct Tile: View {
    let entry: TopShelfSnapshot.Entry
    let label: LocalizedStringKey
    let image: PlatformImage?

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            Color.clear
                .background {
                    if let image {
                        picture(image).resizable().aspectRatio(contentMode: .fill)
                    } else {
                        Palette.night.overlay(alignment: .topTrailing) {
                            Image(systemName: "film").font(.title3).foregroundStyle(Palette.peach.opacity(0.35))
                                .padding(12)
                        }
                    }
                }
                .clipped()
            LinearGradient(colors: [.clear, .black.opacity(0.85)], startPoint: .center, endPoint: .bottom)
            VStack(alignment: .leading, spacing: 3) {
                Text(label).font(.caption2.weight(.bold)).textCase(.uppercase).foregroundStyle(Palette.peach)
                Text(verbatim: entry.title).font(.subheadline.weight(.semibold)).lineLimit(2)
                if let subtitle = entry.subtitle {
                    Text(verbatim: subtitle).font(.caption2).foregroundStyle(.white.opacity(0.75)).lineLimit(1)
                }
                if let progress = entry.progress {
                    ProgressView(value: progress).progressViewStyle(.linear).tint(Palette.peach)
                }
            }
            .foregroundStyle(.white)
            .padding(10)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .combine)
    }
}

private func picture(_ image: PlatformImage) -> Image {
    #if canImport(UIKit)
    Image(uiImage: image)
    #else
    Image(nsImage: image)
    #endif
}

// MARK: On Its Way

struct OnItsWayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "OnItsWay", provider: ShelfProvider()) { entry in
            OnItsWayWidgetView(summary: entry.onItsWay)
                .containerBackground(Palette.night, for: .widget)
                .widgetURL(URL(string: "churn://on-its-way"))
        }
        .configurationDisplayName("On Its Way")
        .description("What's downloading, and when it will be ready.")
        #if os(iOS)
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular, .accessoryInline])
        #else
        .supportedFamilies([.systemSmall, .systemMedium])
        #endif
    }
}

private struct OnItsWayWidgetView: View {
    let summary: OnItsWaySummary?
    @Environment(\.widgetFamily) private var family

    private var allReady: Bool { summary?.items.allSatisfy { $0.stage == .ready } ?? false }
    private var total: Int { (summary?.items.count ?? 0) + (summary?.more ?? 0) }

    var body: some View {
        switch family {
        case .accessoryInline: inline
        case .accessoryCircular: circular
        case .accessoryRectangular: rectangular
        default: home
        }
    }

    @ViewBuilder private var inline: some View {
        if let lead = summary?.lead {
            ViewThatFits {
                HStack(spacing: 4) { Text(verbatim: lead.title); TimeLeft(item: lead, compact: true) }
                Text(verbatim: lead.title)
            }
        } else {
            Text("Nothing on its way")
        }
    }

    @ViewBuilder private var circular: some View {
        if let lead = summary?.lead {
            Ring(item: lead).widgetAccentable()
        } else {
            Image(systemName: "shippingbox").font(.title2)
        }
    }

    @ViewBuilder private var rectangular: some View {
        if let lead = summary?.lead {
            VStack(alignment: .leading, spacing: 2) {
                Text(allReady ? "Ready to Watch" : "On Its Way").font(.caption2.weight(.semibold))
                    .widgetAccentable()
                Text(verbatim: lead.title).font(.headline).lineLimit(1)
                if lead.stage == .downloading || lead.stage == .importing {
                    Bar(item: lead)
                } else {
                    TimeLeft(item: lead, readyBy: true).font(.caption)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            VStack(alignment: .leading) {
                Text("On Its Way").font(.caption2.weight(.semibold)).widgetAccentable()
                Text("Nothing on its way").font(.headline)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder private var home: some View {
        if let summary, !summary.items.isEmpty {
            let shown = family == .systemSmall ? 1 : 2
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline) {
                    Text(verbatim: "Churn").font(.caption.weight(.heavy)).foregroundStyle(Palette.peach)
                    Spacer(minLength: 4)
                    Text(allReady ? "Ready to Watch" : "On Its Way")
                        .font(.caption.weight(.semibold)).foregroundStyle(.secondary).lineLimit(1)
                }
                ForEach(summary.items.prefix(shown)) { item in
                    VStack(alignment: .leading, spacing: 5) {
                        Text(verbatim: item.title).font(.subheadline.weight(.semibold))
                            .lineLimit(family == .systemSmall ? 2 : 1)
                        if item.stage == .downloading || item.stage == .importing { Bar(item: item) }
                        TimeLeft(item: item, readyBy: true).font(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer(minLength: 0)
                if total > shown {
                    Text("and \(total - shown) more").font(.caption2).foregroundStyle(.secondary)
                }
            }
            .foregroundStyle(.white)
        } else {
            Empty(text: "Nothing on its way", hint: "Find something new in Churn.", padding: 0)
        }
    }
}

private struct Empty: View {
    let text: LocalizedStringKey
    let hint: LocalizedStringKey
    /// The widget's own margins, where it keeps them.
    var padding: CGFloat = 16

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: "Churn").font(.headline.weight(.heavy)).foregroundStyle(Palette.peach)
            Spacer(minLength: 0)
            Text(text).font(.subheadline.weight(.semibold)).foregroundStyle(.white)
            Text(hint).font(.caption).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .padding(padding)
    }
}
