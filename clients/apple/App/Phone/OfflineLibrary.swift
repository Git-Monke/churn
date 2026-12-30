import AVFoundation
import ChurnAPI
import ChurnPlayback
import Foundation
import Observation

/// Movies and episodes saved on this iPhone to watch without a connection.
///
/// Churn sends one of two kinds of stream, and each downloads its own way: a
/// file the iPhone can play as it is goes through a background download; a
/// transcoded HLS stream goes through AVAssetDownloadURLSession, Apple's way
/// of saving HLS. Both carry on while the app is in the background. What's
/// saved, and where, is ChurnPlayback's OfflineShelf.
@MainActor @Observable
final class OfflineLibrary {
    /// Max: stream-copy the source without re-encoding, for the fastest prepare and smallest transfer.
    static let quality = PlaybackQuality.max

    private(set) var shelf: OfflineShelf
    /// Downloads Churn wouldn't start, by item, until tried again.
    private(set) var problems: [String: String] = [:]
    @ObservationIgnored private let directory: URL
    @ObservationIgnored private let events = SessionEvents()
    @ObservationIgnored private var hlsSession: AVAssetDownloadURLSession?
    @ObservationIgnored private var fileSession: URLSession?
    /// Items whose `download` call is still between asking Churn and starting
    /// (or saving metadata): a second tap must not start a twin task.
    @ObservationIgnored private var starting: Set<String> = []
    /// Items removed while `client.playback` was still fetching, so that call
    /// must not add them back to the shelf when it returns.
    @ObservationIgnored private var cancelledStarts: Set<String> = []
    /// Fetches the poster saved with a download. URLSession.shared sends
    /// Churn's session cookie, which signing in set.
    @ObservationIgnored private let artworkTransport: any HTTPTransport

    /// - Parameter name: a separate folder and session names for the demo, so
    ///   it never touches real downloads.
    convenience init(name: String = "Offline") {
        self.init(directory: URL.applicationSupportDirectory.appending(path: name, directoryHint: .isDirectory),
                  sessions: name, artwork: URLSessionTransport())
    }

    /// - Parameters:
    ///   - directory: where the list and the files go.
    ///   - sessions: the background sessions' name, or nil for none, as in
    ///     unit tests: then nothing downloads.
    ///   - artwork: how the poster saved with each download is fetched.
    init(directory: URL, sessions name: String?, artwork: any HTTPTransport) {
        self.directory = directory
        artworkTransport = artwork
        shelf = OfflineShelf(directory: directory)
        events.library = self
        guard let name else { return }
        let id = Bundle.main.bundleIdentifier ?? "churn"
        hlsSession = AVAssetDownloadURLSession(configuration: Self.configuration("\(id).\(name).hls"),
                                               assetDownloadDelegate: events, delegateQueue: .main)
        fileSession = URLSession(configuration: Self.configuration("\(id).\(name).files"),
                                 delegate: events, delegateQueue: .main)
        Task { await reconnect() }
    }

    private var allTasks: [URLSessionTask] {
        get async { (await hlsSession?.allTasks ?? []) + (await fileSession?.allTasks ?? []) }
    }

    private static func configuration(_ identifier: String) -> URLSessionConfiguration {
        let configuration = URLSessionConfiguration.background(withIdentifier: identifier)
        // Churn's session cookie, set when the app signs in, opens the stream.
        configuration.httpCookieStorage = .shared
        configuration.httpShouldSetCookies = true
        // Not in Low Data Mode; cellular is fine at this quality.
        configuration.allowsConstrainedNetworkAccess = false
        configuration.sessionSendsLaunchEvents = true
        return configuration
    }

    /// Downloads still running in the background carry on; any that were
    /// under way when the app was stopped, and have no task now, failed.
    private func reconnect() async {
        let running = await allTasks
        try? shelf.failInterrupted(running: Set(running.compactMap(\.taskDescription)).union(starting),
                                   message: String(localized: "The download stopped. Try again."))
    }

    // MARK: Asking

    func title(_ id: String) -> OfflineTitle? { shelf.title(id) }

    /// Why a download didn't start or didn't finish.
    func problem(_ id: String) -> String? {
        if case let .failed(message) = shelf.title(id)?.state { return message }
        return problems[id]
    }

    var downloadingCount: Int {
        shelf.titles.count { if case .downloading = $0.state { true } else { false } }
    }

    /// The saved video, if it's ready to play.
    func playableURL(_ id: String) -> URL? {
        guard let title = shelf.title(id), title.isReady, let url = fileURL(title.path),
              FileManager.default.fileExists(atPath: url.path) else { return nil }
        return url
    }

    /// The saved poster or still, shown when there's no connection.
    func artwork(_ id: String) -> URL? {
        let url = directory.appending(path: "art/\(id).jpg")
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    /// The captions saved with a download, as WebVTT.
    func captions(_ id: String) -> String? {
        try? String(contentsOf: directory.appending(path: "captions/\(id).vtt"), encoding: .utf8)
    }

    /// Saved captions, fetching them from Churn first if the download didn't
    /// get them (extracting them from a file can outlast a server request).
    func loadCaptions(_ id: String, client: ChurnClient?) async -> String? {
        if let text = captions(id) { return text }
        guard let client, let item = try? await client.playback(itemId: id, quality: Self.quality),
              let track = CaptionPreference.best(item.subtitles),
              let text = try? await client.subtitles(track) else { return nil }
        storeCaptions(text, id: id)
        return text
    }

    /// The next saved episode of the same show, to go on to offline.
    func next(after id: String) -> NextEpisode? {
        guard let title = shelf.title(id), title.isEpisode,
              let episodes = shelf.shows.first(where: { $0.name == title.seriesName })?.episodes,
              let index = episodes.firstIndex(where: { $0.id == id }) else { return nil }
        guard let next = episodes[(index + 1)...].first(where: \.isReady) else { return nil }
        return NextEpisode(id: next.id, name: next.name, seasonNumber: next.seasonNumber ?? 0,
                           episodeNumber: next.episodeNumber ?? 0)
    }

    // MARK: Downloading

    /// Asks Churn for the stream at download quality and saves it.
    func download(_ itemId: String, seriesId: String?, client: ChurnClient) async {
        guard starting.insert(itemId).inserted else { return }
        defer { starting.remove(itemId) }
        cancelledStarts.remove(itemId)
        // A saved file is never re-downloaded or overwritten; a running task is
        // left alone too, so two tasks never share one item's shelf entry.
        if playableURL(itemId) != nil { return }
        if case .downloading = shelf.title(itemId)?.state { return }
        let live = await allTasks.contains { $0.taskDescription == itemId && $0.state != .completed && $0.state != .canceling }
        if live, shelf.title(itemId)?.state != nil { return }
        problems[itemId] = nil
        do {
            let item = try await client.playback(itemId: itemId, quality: Self.quality, download: true)
            if cancelledStarts.remove(itemId) != nil { return }
            // HLS subtitle renditions stay remote URLs inside a .movpkg; AVPlayer
            // fetches them when captions are enabled and stalls when they fail.
            let extra = item.playbackMethod == .hls ? [URLQueryItem(name: "subtitles", value: "none")] : []
            guard let url = client.resolve(item.streamUrl, adding: extra) else { throw ChurnError.invalidAddress }
            try shelf.add(OfflineTitle(item: item, seriesId: seriesId, addedAt: .now))
            switch item.playbackMethod {
            case .hls:
                let cookies = HTTPCookieStorage.shared.cookies(for: client.baseURL) ?? []
                let asset = AVURLAsset(url: url, options: [AVURLAssetHTTPCookiesKey: cookies])
                let configuration = AVAssetDownloadConfiguration(asset: asset, title: item.name)
                let task = hlsSession?.makeAssetDownloadTask(downloadConfiguration: configuration)
                task?.taskDescription = item.id
                task?.resume()
            case .direct:
                let task = fileSession?.downloadTask(with: url)
                task?.taskDescription = item.id
                task?.resume()
            }
            await saveArtwork(itemId, client: client)
            await saveCaptions(item, client: client)
        } catch {
            if cancelledStarts.remove(itemId) != nil { return }
            if shelf.title(itemId) == nil {
                // Churn didn't give a stream, so nothing is saved: say so on the button.
                problems[itemId] = error.localizedDescription
            } else if case .downloading = shelf.title(itemId)?.state {
                try? shelf.update(itemId) { $0.state = .failed(error.localizedDescription) }
            }
        }
    }

    /// Stops a download, or deletes a saved title.
    func remove(_ id: String) async {
        cancelledStarts.insert(id)
        for task in await allTasks where task.taskDescription == id {
            task.cancel()
        }
        if let removed = try? shelf.remove(id), let url = fileURL(removed.path) {
            try? FileManager.default.removeItem(at: url)
        }
        if let art = artwork(id) { try? FileManager.default.removeItem(at: art) }
        try? FileManager.default.removeItem(at: directory.appending(path: "captions/\(id).vtt"))
        problems[id] = nil
    }

    /// Signing out takes the household's downloads with it.
    func removeAll() async {
        for title in shelf.titles { await remove(title.id) }
    }

    /// Where playback stopped on this iPhone, and whether Churn has it yet.
    func played(_ id: String, positionTicks: Int, sent: Bool) {
        try? shelf.played(id, positionTicks: positionTicks, sent: sent)
    }

    // MARK: Session events

    func willSave(_ id: String, at location: URL) {
        try? shelf.update(id) { $0.path = Self.homeRelative(location) }
    }

    func progressed(_ id: String, _ fraction: Double) {
        guard case .downloading = shelf.title(id)?.state else { return }
        // Saving the list on every tick would be wasteful; whole percents are enough.
        let rounded = (min(max(fraction, 0), 1) * 100).rounded() / 100
        if case let .downloading(current) = shelf.title(id)?.state, current == rounded { return }
        try? shelf.update(id) { $0.state = .downloading(progress: rounded) }
    }

    /// A file download finished: move it before the system deletes it.
    func fileArrived(_ id: String, at location: URL, response: URLResponse?) {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 200
        guard (200..<300).contains(status) else {
            try? shelf.update(id) { $0.state = .failed(String(localized: "Churn answered \(status).")) }
            return
        }
        let ext = response?.suggestedFilename.map { ($0 as NSString).pathExtension }.flatMap { $0.isEmpty ? nil : $0 } ?? "mp4"
        let destination = directory.appending(path: "files/\(id).\(ext)")
        do {
            try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? FileManager.default.removeItem(at: destination)
            try FileManager.default.moveItem(at: location, to: destination)
            try shelf.update(id) { $0.path = Self.homeRelative(destination) }
        } catch {
            try? shelf.update(id) { $0.state = .failed(error.localizedDescription) }
        }
    }

    func finished(_ id: String, error: (any Error)?) {
        guard let title = shelf.title(id) else { return }
        if let error {
            // Cancelled because it was removed: nothing to record.
            if (error as? URLError)?.code == .cancelled { return }
            if title.isReady { return }
            try? shelf.update(id) { $0.state = .failed(error.localizedDescription) }
            return
        }
        // Only trust a finished task that left its file behind. A failed attempt
        // with no file (e.g. an HTTP error answer) keeps its recorded reason,
        // while a file that did arrive still becomes playable.
        guard let url = fileURL(title.path), FileManager.default.fileExists(atPath: url.path) else {
            if case .failed = title.state { return }
            try? shelf.update(id) { $0.state = .failed(String(localized: "The download didn't save.")) }
            return
        }
        let bytes = Self.size(of: url)
        try? shelf.update(id) {
            $0.state = .ready
            $0.bytes = bytes
        }
    }

    // MARK: Files

    private func fileURL(_ path: String?) -> URL? {
        path.map { URL.homeDirectory.appending(path: $0) }
    }

    /// A path under the home directory, kept relative so it survives the
    /// container moving. AVAssetDownloadTask can report its location with a
    /// prefix such as "/.nofollow", so the home directory is looked for
    /// anywhere in the path, not only at the start.
    static func homeRelative(_ url: URL) -> String {
        let home = URL.homeDirectory.standardizedFileURL.path + "/"
        let path = url.standardizedFileURL.path
        guard let range = path.range(of: home) else { return path }
        return String(path[range.upperBound...])
    }

    private static func size(of url: URL) -> Int64 {
        let keys: Set<URLResourceKey> = [.totalFileAllocatedSizeKey, .isDirectoryKey]
        if (try? url.resourceValues(forKeys: keys))?.isDirectory != true {
            return Int64((try? url.resourceValues(forKeys: keys))?.totalFileAllocatedSize ?? 0)
        }
        let files = FileManager.default.enumerator(at: url, includingPropertiesForKeys: Array(keys))
        var total: Int64 = 0
        while let file = files?.nextObject() as? URL {
            total += Int64((try? file.resourceValues(forKeys: keys))?.totalFileAllocatedSize ?? 0)
        }
        return total
    }

    /// The track in the viewer's language goes with the download, so captions
    /// can be turned on with no connection, whether or not they're on now.
    private func saveCaptions(_ item: PlaybackItem, client: ChurnClient) async {
        guard let track = CaptionPreference.best(item.subtitles),
              let text = try? await client.subtitles(track) else { return }
        storeCaptions(text, id: item.id)
    }

    private func storeCaptions(_ text: String, id: String) {
        let destination = directory.appending(path: "captions/\(id).vtt")
        try? FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? Data(text.utf8).write(to: destination, options: .atomic)
    }

    private func saveArtwork(_ id: String, client: ChurnClient) async {
        let url = client.imageURL(itemId: id, maxWidth: 400)
        guard let (data, response) = try? await artworkTransport.send(URLRequest(url: url)),
              response.statusCode == 200 else { return }
        let destination = directory.appending(path: "art/\(id).jpg")
        try? FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: destination, options: .atomic)
    }
}

/// The sessions' delegate. Both sessions deliver on the main queue.
private final class SessionEvents: NSObject, AVAssetDownloadDelegate, URLSessionDownloadDelegate, @unchecked Sendable {
    weak var library: OfflineLibrary?

    private func on(_ task: URLSessionTask, _ act: @MainActor (OfflineLibrary, String) -> Void) {
        guard let id = task.taskDescription else { return }
        MainActor.assumeIsolated {
            if let library { act(library, id) }
        }
    }

    // HLS
    func urlSession(_ session: URLSession, assetDownloadTask: AVAssetDownloadTask, willDownloadTo location: URL) {
        on(assetDownloadTask) { $0.willSave($1, at: location) }
    }

    func urlSession(_ session: URLSession, assetDownloadTask: AVAssetDownloadTask, didFinishDownloadingTo location: URL) {
        on(assetDownloadTask) { $0.willSave($1, at: location) }
    }

    func urlSession(_ session: URLSession, assetDownloadTask: AVAssetDownloadTask, didLoad timeRange: CMTimeRange,
                    totalTimeRangesLoaded loadedTimeRanges: [NSValue], timeRangeExpectedToLoad: CMTimeRange) {
        let loaded = loadedTimeRanges.map(\.timeRangeValue.duration.seconds).reduce(0, +)
        let expected = timeRangeExpectedToLoad.duration.seconds
        guard expected > 0 else { return }
        on(assetDownloadTask) { $0.progressed($1, loaded / expected) }
    }

    // Files
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard totalBytesExpectedToWrite > 0 else { return }
        on(downloadTask) { $0.progressed($1, Double(totalBytesWritten) / Double(totalBytesExpectedToWrite)) }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        let response = downloadTask.response
        on(downloadTask) { $0.fileArrived($1, at: location, response: response) }
    }

    // Both
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        on(task) { $0.finished($1, error: error) }
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        guard let identifier = session.configuration.identifier else { return }
        BackgroundSessionEvents.finished(identifier)
    }
}

/// completionHandlers handed to `handleEventsForBackgroundURLSession`,
/// held until the matching session says it has delivered all pending events.
enum BackgroundSessionEvents {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var handlers: [String: () -> Void] = [:]

    static func store(_ handler: @escaping () -> Void, for identifier: String) {
        lock.lock()
        defer { lock.unlock() }
        handlers[identifier] = handler
    }

    static func finished(_ identifier: String) {
        lock.lock()
        let handler = handlers.removeValue(forKey: identifier)
        lock.unlock()
        handler?()
    }
}
