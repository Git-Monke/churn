import SwiftUI

// The picture behind a page that follows focus, as on Apple's TV app: move
// to a card and, after a moment, its backdrop fades in behind everything.

extension FocusedValues {
    /// SwiftUI removes this value when the card loses focus or disappears.
    @Entry var shelfBackdrop: URL?
}

struct FocusedArt {
    let url: URL?
    let dimmed: Bool

    init(hero: URL?, shelf: URL?) {
        url = shelf ?? hero
        dimmed = shelf != nil
    }
}

/// The full-screen picture behind the page. It keeps the old picture until
/// the new one has loaded, then crossfades, so moving fast never flashes black.
struct PageBackdrop: View {
    let art: FocusedArt
    @State private var shown: (url: URL, image: Image)?

    var body: some View {
        ZStack {
            Color.black
            if let shown {
                shown.image.resizable().aspectRatio(contentMode: .fill)
                    .id(shown.url)
                    .transition(.opacity)
            }
            // White text sits on the left and the rows lower down: darken
            // from the left and towards the bottom.
            LinearGradient(colors: [.black.opacity(0.85), .black.opacity(0.4), .clear],
                           startPoint: .leading, endPoint: .trailing)
            LinearGradient(colors: [.clear, .black.opacity(0.9)], startPoint: .center, endPoint: .bottom)
            Color.black.opacity(art.dimmed ? 0.45 : 0)
        }
        .animation(.easeInOut(duration: 0.6), value: art.dimmed)
        .ignoresSafeArea()
        .accessibilityHidden(true)
        .task(id: art.url) {
            guard let url = art.url else {
                shown = nil
                return
            }
            guard url != shown?.url else { return }
            // Wait for focus to settle, so sweeping along a row doesn't load every card's picture.
            try? await Task.sleep(for: .milliseconds(350))
            guard !Task.isCancelled else { return }
            let response = try? await ImageCache.session.data(from: url)
            guard !Task.isCancelled else { return }
            // A missing image must not leave another title's backdrop on screen.
            let image = response.flatMap { UIImage(data: $0.0) }
            withAnimation(.easeInOut(duration: 0.6)) {
                shown = image.map { (url, Image(uiImage: $0)) }
            }
        }
    }
}
