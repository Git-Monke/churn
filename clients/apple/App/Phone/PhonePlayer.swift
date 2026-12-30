import AVKit
import ChurnAPI
import ChurnPlayback
import Network
import Synchronization
import SwiftUI

/// Whether the iPhone has a connection to Churn's server right now.
final class NetworkWatch: Sendable {
    static let shared = NetworkWatch()
    private let monitor = NWPathMonitor()
    private static let state = Mutex(true)

    private init() {
        monitor.pathUpdateHandler = { path in
            Self.state.withLock { $0 = path.status == .satisfied }
        }
        monitor.start(queue: DispatchQueue(label: "churn.network-watch"))
    }

    var isOnline: Bool { Self.state.withLock { $0 } }
}

extension PlaybackQuality {
    /// Label for the streaming quality picker, matching Churn's presets.
    var label: String {
        switch self {
        case .max: String(localized: "Max (Original)")
        case .high: String(localized: "High (1080p)")
        case .medium: String(localized: "Medium (720p)")
        case .low: String(localized: "Low (480p)")
        }
    }

    /// Streaming quality chosen on this device; defaults to Max.
    static var streaming: PlaybackQuality {
        PlaybackQuality(rawValue: UserDefaults.standard.string(forKey: "streamingQuality") ?? "") ?? .max
    }
}

/// The system player, full screen, over the app. It has AirPlay built in, so
/// at home a title can go to the Apple TV; progress goes to Churn either way,
/// so it can be resumed on any device. A show goes on to its next episode.
@MainActor
final class PhonePlayer: NSObject, @MainActor AVPlayerViewControllerDelegate {
    /// Called once the viewer has closed the player.
    var closed: () -> Void = {}
    private var controller: AVPlayerViewController?
    private var session: ItemSession?
    private var client: ChurnClient?
    private var offline: OfflineLibrary?
    private var churnPosition: (String) -> Int? = { _ in nil }

    /// - Parameters:
    ///   - client: Churn, or nil with no connection (a saved title still plays).
    ///   - churnPosition: where Churn says an item stopped, from Continue Watching.
    func present(_ request: PlayRequest, client: ChurnClient?, offline: OfflineLibrary,
                 churnPosition: @escaping (String) -> Int?) {
        guard controller == nil, let presenter = Self.topViewController() else {
            closed()
            return
        }
        self.client = client
        self.offline = offline
        self.churnPosition = churnPosition
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        let controller = AVPlayerViewController()
        controller.delegate = self
        controller.modalPresentationStyle = .fullScreen
        // Picture in Picture needs the player to come back when it ends;
        // until that's built, it stays off rather than half-working.
        controller.allowsPictureInPicturePlayback = false
        self.controller = controller
        presenter.present(controller, animated: true)
        load(request)
    }

    private func load(_ request: PlayRequest) {
        guard let controller, let offline else { return }
        session?.close()
        let session = ItemSession(request: request, client: client, offline: offline,
                                  churnPosition: churnPosition(request.itemId))
        session.ended = { [weak self] next in
            if let next {
                self?.load(PlayRequest(itemId: next.id, title: next.name))
            } else {
                self?.dismiss()
            }
        }
        session.failed = { [weak self] message in self?.show(problem: message, title: request.title) }
        self.session = session
        Task { await session.start(in: controller) }
    }

    private func show(problem: String, title: String) {
        let alert = UIAlertController(title: String(localized: "Can't play \(title)"), message: problem, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: String(localized: "OK"), style: .default) { [weak self] _ in self?.dismiss() })
        controller?.present(alert, animated: true)
    }

    private func dismiss() {
        guard let controller else { return }
        controller.presentingViewController?.dismiss(animated: true)
        finish()
    }

    private func finish() {
        session?.close()
        session = nil
        controller = nil
        closed()
    }

    // The viewer tapped Close (or swiped the player away).
    func playerViewController(_ playerViewController: AVPlayerViewController,
                              willEndFullScreenPresentationWithAnimationCoordinator coordinator: any UIViewControllerTransitionCoordinator) {
        coordinator.animate(alongsideTransition: nil) { context in
            guard !context.isCancelled else { return }
            guard self.controller === playerViewController else { return }
            self.finish()
        }
    }

    private static func topViewController() -> UIViewController? {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        var top = scene?.keyWindow?.rootViewController
        while let next = top?.presentedViewController { top = next }
        return top
    }
}

/// One title in the player: the copy saved on this iPhone if there is one,
/// otherwise Churn's stream. It starts where the viewer left off, and keeps
/// Churn told where playback is (ChurnPlayback, as on the TV); with no
/// connection, the position waits on the iPhone until Churn can have it.
@MainActor
final class ItemSession {
    let request: PlayRequest
    private let client: ChurnClient?
    private let offline: OfflineLibrary
    private let churnPosition: Int?
    /// The title ended: with the next episode to go on to, or nil to close.
    var ended: (NextEpisode?) -> Void = { _ in }
    var failed: (String) -> Void = { _ in }

    private var player: AVPlayer?
    private var next: NextEpisode?
    private var reporter: PlaybackReporter?
    private var captions: CaptionsDriver?
    private var timeObserver: Any?
    private var tokens: [any NSObjectProtocol] = []
    private var rateObservation: NSKeyValueObservation?
    private var lastPaused: Bool?
    private var closed = false

    init(request: PlayRequest, client: ChurnClient?, offline: OfflineLibrary, churnPosition: Int?) {
        self.request = request
        self.client = client
        self.offline = offline
        self.churnPosition = churnPosition
    }

    /// What to play, from either source.
    private struct Source {
        let asset: AVURLAsset
        let metadata: [AVMetadataItem]
        let positionTicks: Int?
        let runtimeTicks: Int?
        let next: NextEpisode?
        let reporter: PlaybackReporter
        /// Churn's subtitle tracks and how to fetch one; a download has its saved captions instead.
        var tracks: [PlaybackSubtitle] = []
        var loadCaptions: ((PlaybackSubtitle) async throws -> String)?
        var savedCaptions: String?
        var preferDrawnCaptions = false
    }

    private func saved() async -> Source? {
        let id = request.itemId
        guard let url = offline.playableURL(id), let title = offline.title(id) else { return nil }
        let (client, offline) = (client, offline)
        let cookies = client.map { HTTPCookieStorage.shared.cookies(for: $0.baseURL) ?? [] } ?? []
        let captionsClient: ChurnClient? = NetworkWatch.shared.isOnline ? client : nil
        let savedCaptions = await offline.loadCaptions(id, client: captionsClient)
        let reporter = PlaybackReporter(playSessionId: title.playSessionId, mediaSourceId: title.mediaSourceId,
                                        playbackMethod: title.playbackMethod.rawValue) { kind, report in
            var sent = false
            if let client, NetworkWatch.shared.isOnline {
                sent = (try? await client.report(itemId: id, kind, report)) != nil
            }
            await offline.played(id, positionTicks: report.positionTicks, sent: sent)
        }
        return Source(asset: AVURLAsset(url: url, options: [AVURLAssetHTTPCookiesKey: cookies]),
                      metadata: Self.metadata(name: title.name, series: title.seriesName, season: title.seasonNumber,
                                              episode: title.episodeNumber, overview: title.overview),
                      positionTicks: OfflineStart.positionTicks(local: title, churn: churnPosition),
                      runtimeTicks: title.runtimeTicks, next: offline.next(after: id), reporter: reporter,
                      savedCaptions: savedCaptions,
                      preferDrawnCaptions: title.playbackMethod == .hls)
    }

    private func streamed() async throws -> Source {
        guard let client else { throw ChurnError.http(status: 0, code: "offline", message: String(localized: "Churn can't be reached, and this isn't downloaded.")) }
        let item = try await client.playback(itemId: request.itemId, quality: .streaming)
        guard let url = client.resolve(item.streamUrl) else { throw ChurnError.invalidAddress }
        let cookies = HTTPCookieStorage.shared.cookies(for: client.baseURL) ?? []
        let itemId = item.id
        let reporter = PlaybackReporter(item: item) { kind, report in
            try await client.report(itemId: itemId, kind, report)
        }
        return Source(asset: AVURLAsset(url: url, options: [AVURLAssetHTTPCookiesKey: cookies]),
                      metadata: Self.metadata(name: item.name, series: item.seriesName, season: item.seasonNumber,
                                              episode: item.episodeNumber, overview: item.overview),
                      positionTicks: item.positionTicks, runtimeTicks: item.runtimeTicks,
                      next: item.nextEpisode, reporter: reporter,
                      tracks: item.subtitles, loadCaptions: { try await client.subtitles($0) })
    }

    private var now: Double { ProcessInfo.processInfo.systemUptime }
    private var position: Double {
        let seconds = player?.currentTime().seconds ?? 0
        return seconds.isFinite ? seconds : 0
    }
    private var paused: Bool { player?.timeControlStatus == .paused }

    func start(in controller: AVPlayerViewController) async {
        do {
            let source: Source
            if let saved = await saved() { source = saved } else { source = try await streamed() }
            guard !closed else { return }
            let playerItem = AVPlayerItem(asset: source.asset)
            playerItem.externalMetadata = source.metadata
            let player = AVPlayer(playerItem: playerItem)
            next = source.next
            reporter = source.reporter
            self.player = player
            controller.player = player
            SharePlay.shared.coordinate(player, playing: request)

            try await Self.waitUntilReady(playerItem)
            guard !closed else { return }
            // Seek before play(), so playback starts at the resume point.
            let start = StartPosition.seconds(requested: request.startSeconds, saved: source.positionTicks,
                                              runtimeTicks: source.runtimeTicks)
            if start > 0 {
                let tolerance = CMTime(seconds: 0.5, preferredTimescale: 600)
                await player.seek(to: CMTime(seconds: start, preferredTimescale: 600),
                                  toleranceBefore: tolerance, toleranceAfter: tolerance)
            }
            guard !closed else { return }
            observe(player, playerItem)
            let captions = CaptionsDriver(player: player, item: playerItem, controller: controller,
                                          tracks: source.tracks, saved: source.savedCaptions,
                                          preferDrawn: source.preferDrawnCaptions, load: source.loadCaptions)
            self.captions = captions
            Task { await captions.start() }
            player.play()
            await reporter?.start(position: position, now: now)
        } catch {
            guard !closed else { return }
            failed(error.localizedDescription)
        }
    }

    /// Stop, and tell Churn where.
    func close() {
        guard !closed else { return }
        closed = true
        let (reporter, position, now) = (reporter, position, now)
        player?.pause()
        if let timeObserver { player?.removeTimeObserver(timeObserver) }
        captions?.stop()
        tokens.forEach(NotificationCenter.default.removeObserver)
        rateObservation?.invalidate()
        Task { await reporter?.stop(position: position, now: now) }
    }

    private func observe(_ player: AVPlayer, _ playerItem: AVPlayerItem) {
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 1, preferredTimescale: 600),
                                                      queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        rateObservation = player.observe(\.timeControlStatus, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in self?.playStateChanged() }
        }
        let center = NotificationCenter.default
        tokens = [
            center.addObserver(forName: AVPlayerItem.timeJumpedNotification, object: playerItem, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.reportNow() }
            },
            center.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: playerItem, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.reachedEnd() }
            },
            center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    // Playing on the Apple TV over AirPlay carries on with the
                    // iPhone locked; playing on the iPhone itself pauses.
                    if self?.player?.isExternalPlaybackActive != true { self?.player?.pause() }
                    self?.reportNow()
                }
            },
        ]
    }

    private func reachedEnd() {
        close()
        ended(next)
    }

    private func tick() {
        let (reporter, position, paused, now) = (reporter, position, paused, now)
        Task { await reporter?.tick(position: position, paused: paused, now: now) }
    }

    private func playStateChanged() {
        // Buffering is neither a pause nor a resume.
        guard player?.timeControlStatus != .waitingToPlayAtSpecifiedRate, paused != lastPaused else { return }
        lastPaused = paused
        reportNow()
    }

    private func reportNow() {
        let (reporter, position, paused, now) = (reporter, position, paused, now)
        Task { await reporter?.changed(position: position, paused: paused, now: now) }
    }

    private static func waitUntilReady(_ item: AVPlayerItem) async throws {
        let deadline = ContinuousClock.now + .seconds(60)
        while ContinuousClock.now < deadline {
            switch item.status {
            case .readyToPlay: return
            case .failed: throw item.error ?? ChurnError.http(status: 0, code: nil, message: String(localized: "The video didn't load."))
            default: try await Task.sleep(for: .milliseconds(100))
            }
        }
        throw ChurnError.http(status: 0, code: "timeout", message: String(localized: "The video took more than a minute to start."))
    }

    /// The title and episode shown in the player, and on the TV over AirPlay.
    private static func metadata(name: String, series: String?, season: Int?, episode: Int?,
                                 overview: String?) -> [AVMetadataItem] {
        func entry(_ identifier: AVMetadataIdentifier, _ value: String?) -> AVMetadataItem? {
            guard let value, !value.isEmpty else { return nil }
            let metadata = AVMutableMetadataItem()
            metadata.identifier = identifier
            metadata.value = value as NSString
            metadata.extendedLanguageTag = "und"
            return metadata.copy() as? AVMetadataItem
        }
        let subtitle = [series, Format.episode(season, episode)].compactMap { $0 }.joined(separator: " · ")
        return [
            entry(.commonIdentifierTitle, name),
            entry(.iTunesMetadataTrackSubTitle, subtitle),
            entry(.commonIdentifierDescription, overview),
        ].compactMap { $0 }
    }
}
