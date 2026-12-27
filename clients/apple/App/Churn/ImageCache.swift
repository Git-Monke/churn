import SwiftUI

/// Posters and backdrops are cached on disk, so a row scrolled back into view
/// doesn't download them again. Churn sends them with a one-day max-age, and
/// AsyncImage honours it on tvOS 27; this gives it room to keep a library's
/// worth. tvOS 26 has no way to give AsyncImage a cache, so there it loads as before.
enum ImageCache {
    static let session: URLSession = {
        let configuration = URLSessionConfiguration.default
        let folder = URL.cachesDirectory.appending(path: "Images", directoryHint: .isDirectory)
        configuration.urlCache = URLCache(memoryCapacity: 64 * 1024 * 1024, diskCapacity: 512 * 1024 * 1024,
                                          directory: folder)
        return URLSession(configuration: configuration)
    }()
}

extension View {
    @ViewBuilder func imageCache() -> some View {
        #if compiler(>=6.4)
        if #available(tvOS 27, *) {
            asyncImageURLSession(ImageCache.session)
        } else {
            self
        }
        #else
        self
        #endif
    }
}
