import ChurnAPI
import Foundation
import TVServices

/// Churn's Top Shelf: Ready to watch, Continue watching and Up next, from the snapshot the app
/// saves. Selecting a tile opens its page; Play resumes it.
final class ContentProvider: TVTopShelfContentProvider {
    // The completion form: the async one returns a non-Sendable value, which
    // Swift 6 refuses. Reading a small file needs no concurrency anyway.
    override func loadTopShelfContent(completionHandler: @escaping ((any TVTopShelfContent)?) -> Void) {
        completionHandler(content())
    }

    private func content() -> (any TVTopShelfContent)? {
        // Nil shows the static Top Shelf image instead: nobody signed in yet,
        // or nothing in progress.
        guard let store = TopShelfStore.shared() else { return nil }
        let snapshot = store.load()
        guard !snapshot.isEmpty else { return nil }

        func section(_ title: String, _ entries: [TopShelfSnapshot.Entry]) -> TVTopShelfItemCollection<TVTopShelfSectionedItem>? {
            guard !entries.isEmpty else { return nil }
            let items = entries.map { entry in
                let item = TVTopShelfSectionedItem(identifier: entry.id)
                item.title = entry.subtitle.map { "\(entry.title): \($0)" } ?? entry.title
                item.imageShape = .hdtv
                if store.hasImage(for: entry) {
                    item.setImageURL(store.imageFile(for: entry), for: [.screenScale1x, .screenScale2x])
                }
                if let progress = entry.progress { item.playbackProgress = progress }
                item.displayAction = TVTopShelfAction(url: DeepLink.title(itemId: entry.pageId).url)
                item.playAction = TVTopShelfAction(url: DeepLink.play(itemId: entry.id).url)
                return item
            }
            let collection = TVTopShelfItemCollection(items: items)
            collection.title = title
            return collection
        }

        let sections = [
            section(String(localized: "Ready to watch"), snapshot.ready),
            section(String(localized: "Continue watching"), snapshot.inProgress),
            section(String(localized: "Up next"), snapshot.upNext),
        ].compactMap { $0 }
        return TVTopShelfSectionedContent(sections: sections)
    }
}
