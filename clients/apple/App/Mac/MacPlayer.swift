import AVKit
import ChurnAPI
import ChurnPlayback
import MediaPlayer
import SwiftUI

/// A player window: the system player (AVPlayerView), with its own AirPlay,
/// Picture in Picture, subtitle menu and full screen. Progress goes to Churn
/// as on the TV and iPhone, so it can be resumed on any device; a show goes
/// on to its next episode. Closing the window stops it.
struct MacPlayerWindow: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let request: PlayRequest
    @State private var playback = MacPlayback()
    @State private var problem: String?
    @State private var controls = PlayerControls()

    var body: some View {
        PlayerSurface(player: playback.player, showControls: controls.visible) { controls.pointerMoved() }
            .overlay(alignment: .bottom) {
                if let line = playback.caption {
                    Text(verbatim: line)
                        .font(.title2.weight(.semibold))
                        .multilineTextAlignment(.center)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 14).padding(.vertical, 6)
                        .background(.black.opacity(0.7), in: .rect(cornerRadius: 6))
                        .padding(.bottom, 60)
                        .allowsHitTesting(false)
                }
            }
            .overlay {
                if playback.isLoading, problem == nil { ProgressView().controlSize(.large) }
            }
            .overlay(alignment: .top) {
                if let time = playback.seekTimestamp {
                    Text(verbatim: time)
                        .font(.title2.monospacedDigit().weight(.semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 14).padding(.vertical, 6)
                        .background(.black.opacity(0.7), in: .capsule)
                        .padding(.top, 16)
                        .allowsHitTesting(false)
                }
            }
            .background(.black)
            .navigationTitle(playback.title ?? request.title)
            .frame(minWidth: 480, minHeight: 270)
            .overlay(alignment: .topTrailing) {
                if controls.visible {
                    Button {
                        NSApp.sendAction(#selector(NSWindow.toggleFullScreen(_:)), to: nil, from: nil)
                    } label: {
                        Label("Toggle Full Screen", systemImage: "arrow.up.left.and.arrow.down.right")
                            .labelStyle(.iconOnly)
                            .frame(width: 32, height: 28)
                            .background(.black.opacity(0.55), in: .capsule)
                    }
                    .buttonStyle(.plain)
                    .help("Toggle Full Screen")
                    .padding(.trailing, 8)
                    .padding(.top, 6)
                }
            }
            .ignoresSafeArea()
            // Handoff: pick it up on the iPhone or iPad at the same moment.
            .userActivity(ChurnActivity.watchingType, isActive: playback.current != nil) { activity in
                guard let current = playback.current,
                      let handoff = model.activity(watching: current, at: playback.handoffSeconds) else { return }
                activity.title = current.title
                activity.addUserInfoEntries(from: handoff.userInfo)
                activity.webpageURL = model.client?.baseURL
                activity.isEligibleForHandoff = true
            }
            .alert(Text("Can't play \(request.title)"), isPresented: .constant(problem != nil)) {
                Button("OK") { dismiss() }
            } message: {
                Text(verbatim: problem ?? "")
            }
            .task {
                playback.ended = { dismiss() }
                playback.failed = { problem = $0 }
                await playback.start(request, client: model.client)
            }
            .onDisappear {
                controls.stop()
                playback.close()
                Task { await model.refresh() }
            }
    }
}

/// One idle timer per player window, shared by the window buttons and
/// the full-screen toggle. Movement invalidates the previous deadline.
@MainActor @Observable
final class PlayerControls {
    private(set) var visible = false
    @ObservationIgnored private var hide: Task<Void, Never>?

    @discardableResult
    func pointerMoved(sleep: @escaping @MainActor (Duration) async throws -> Void = {
        try await Task.sleep(for: $0)
    }) -> Task<Void, Never> {
        hide?.cancel()
        visible = true
        let task = Task { [weak self] in
            do { try await sleep(.seconds(2)) } catch { return }
            guard !Task.isCancelled else { return }
            self?.visible = false
        }
        hide = task
        return task
    }

    func stop() {
        hide?.cancel()
        hide = nil
        visible = false
    }
}

/// Attach the empty player before loading the first item. If AVKit first
/// sees an already loaded item, the elapsed label can stay at zero until
/// the controls are hidden and shown again.
private struct PlayerSurface: NSViewRepresentable {
    let player: AVPlayer
    let showControls: Bool
    let pointerMoved: () -> Void

    func makeNSView(context: Context) -> PlayerHost { PlayerHost(player: player) }

    func updateNSView(_ host: PlayerHost, context: Context) {
        host.pointerMoved = pointerMoved
        host.showControls = showControls
    }

    static func dismantleNSView(_ host: PlayerHost, coordinator: ()) {
        host.stopListening()
        host.pointerMoved = nil
    }
}

final class PlayerHost: NSView {
    let video = AVPlayerView()
    private let notifications: NotificationCenter
    typealias InstallMonitor = (@escaping (NSEvent) -> NSEvent?) -> Any?
    private let installMonitor: InstallMonitor
    private var monitor: Any?
    var pointerMoved: (() -> Void)?
    var showControls = false {
        didSet { if oldValue != showControls { updateButtons() } }
    }

    init(player: AVPlayer, notifications: NotificationCenter = .default,
         installMonitor: @escaping InstallMonitor = { handler in
             NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .mouseMoved, .leftMouseDown], handler: handler)
         }) {
        self.notifications = notifications
        self.installMonitor = installMonitor
        super.init(frame: .zero)
        video.frame = bounds
        video.autoresizingMask = [.width, .height]
        video.controlsStyle = .inline
        // Keep video, captions and timestamps in one window in full screen.
        // AVKit's own button would move just the video to a second window.
        video.showsFullScreenToggleButton = false
        video.allowsPictureInPicturePlayback = true
        video.showsSharingServiceButton = false
        video.updatesNowPlayingInfoCenter = false
        video.player = player
        addSubview(video)
    }

    required init?(coder: NSCoder) { nil }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        stopListening()
        guard let window else { return }
        // Any exposed backing at the edge of the video should match the letterbox.
        window.backgroundColor = .black
        window.titlebarSeparatorStyle = .none
        window.acceptsMouseMovedEvents = true
        // AppKit owns these buttons in full screen. Apply the idle state
        // before the exit animation exposes them, then reconcile after it.
        notifications.addObserver(self, selector: #selector(willExitFullScreen),
                                  name: NSWindow.willExitFullScreenNotification, object: window)
        notifications.addObserver(self, selector: #selector(didExitFullScreen),
                                  name: NSWindow.didExitFullScreenNotification, object: window)
        updateButtons()
        // AVKit handles pointer tracking over its own view and treats arrow
        // keys as one-second steps. Observe events in this player window only.
        monitor = installMonitor { [weak self] event in
            guard let self, let target = event.window, target.isKeyWindow,
                  target === self.window,
                  target.attachedSheet == nil else { return event }
            if event.type == .mouseMoved {
                self.pointerMoved?()
                return event
            }
            if event.type == .leftMouseDown {
                guard event.clickCount == 2,
                      PlayerSeek.isVideoPoint(self.video.convert(event.locationInWindow, from: nil),
                                              bounds: self.video.bounds, video: self.video.videoBounds) else { return event }
                target.toggleFullScreen(nil)
                return nil
            }
            if let player = self.video.player, player.currentItem?.status == .readyToPlay,
               PlayerSeek.handleWindowSpace(event, windowHasFocus: target.firstResponder === target, toggle: {
                   player.timeControlStatus == .paused ? player.play() : player.pause()
               }) {
                return nil
            }
            return PlayerSeek.handleKey(event, editingText: target.firstResponder is NSTextView) { offset in
                guard let player = self.video.player else { return false }
                return PlayerSeek.jump(player, by: offset)
            }
        }
    }

    @objc private func willExitFullScreen(_ notification: Notification) {
        updateButtons(exitingFullScreen: true)
    }

    @objc private func didExitFullScreen(_ notification: Notification) {
        updateButtons()
    }

    func stopListening() {
        notifications.removeObserver(self, name: NSWindow.willExitFullScreenNotification, object: nil)
        notifications.removeObserver(self, name: NSWindow.didExitFullScreenNotification, object: nil)
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
    }

    private func updateButtons(exitingFullScreen: Bool = false) {
        guard let window, exitingFullScreen || !window.styleMask.contains(.fullScreen) else { return }
        for button in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
            window.standardWindowButton(button)?.isHidden = !showControls
        }
    }
}

enum PlayerSeek {
    // Leave the top window buttons and the bottom transport controls alone.
    static func isVideoPoint(_ point: CGPoint, bounds: CGRect, video: CGRect) -> Bool {
        video.contains(point) && bounds.insetBy(dx: 0, dy: 60).contains(point)
    }

    static func clock(_ seconds: Double) -> String? {
        guard seconds.isFinite, seconds >= 0, seconds < Double(Int.max) else { return nil }
        // Match the native elapsed label at fractional seconds.
        return Format.clock(seconds.rounded())
    }

    // A seek can move focus off AVKit's play button and onto the window.
    // Focused controls and text fields must keep their own Space behavior.
    @MainActor static func handleWindowSpace(_ event: NSEvent, windowHasFocus: Bool, toggle: () -> Void) -> Bool {
        guard windowHasFocus, event.charactersIgnoringModifiers == " ",
              event.modifierFlags.intersection([.command, .control, .option, .shift, .function]).isEmpty else {
            return false
        }
        if !event.isARepeat { toggle() }
        return true
    }

    @MainActor static func handleKey(_ event: NSEvent, editingText: Bool, jump: (Double) -> Bool) -> NSEvent? {
        guard !editingText, let seconds = offset(key: event.specialKey, modifiers: event.modifierFlags),
              jump(seconds) else { return event }
        return nil
    }

    static func offset(key: NSEvent.SpecialKey?, modifiers: NSEvent.ModifierFlags) -> Double? {
        guard modifiers.intersection([.command, .control, .option]).isEmpty else { return nil }
        let step = modifiers.contains(.shift) ? 30.0 : 10.0
        switch key {
        case .leftArrow: return -step
        case .rightArrow: return step
        default: return nil
        }
    }

    static func target(position: Double, offset: Double, duration: Double) -> Double? {
        guard position.isFinite, offset.isFinite else { return nil }
        let seconds = max(0, position + offset)
        return duration.isFinite && duration > 0 ? min(seconds, duration) : seconds
    }

    @MainActor static func jump(_ player: AVPlayer, by seconds: Double) -> Bool {
        guard let item = player.currentItem else { return false }
        return jump(by: seconds, status: item.status, position: player.currentTime().seconds,
                    duration: item.duration.seconds) { time in
            player.seek(to: time, toleranceBefore: .zero, toleranceAfter: .zero)
        }
    }

    static func jump(by seconds: Double, status: AVPlayerItem.Status, position: Double,
                     duration: Double, seek: (CMTime) -> Void) -> Bool {
        guard status == .readyToPlay,
              let time = target(position: position, offset: seconds, duration: duration) else { return false }
        seek(CMTime(seconds: time, preferredTimescale: 600))
        return true
    }
}

/// One title at a time in a player window, then the next episode. Streams
/// from Churn (the Mac doesn't keep downloads) and keeps Churn told where
/// playback is, with ChurnPlayback's reporter, as the other apps do.
@MainActor @Observable
final class MacPlayback {
    let player = AVPlayer()
    private(set) var isLoading = true
    private(set) var current: PlayRequest?
    private(set) var title: String?
    /// Captions drawn over the video when the stream has none of its own.
    private(set) var caption: String?
    /// Where playback is, to the nearest ten seconds: enough for Handoff,
    /// and changing rarely enough not to redraw the window every second.
    private(set) var handoffSeconds = 0.0
    private(set) var seekTimestamp: String?
    @ObservationIgnored private var hideTimestamp: Task<Void, Never>?

    var ended: () -> Void = {}
    var failed: (String) -> Void = { _ in }

    @ObservationIgnored private var client: ChurnClient?
    @ObservationIgnored private var reporter: PlaybackReporter?
    @ObservationIgnored private var next: NextEpisode?
    @ObservationIgnored private var track: CaptionTrack?
    @ObservationIgnored private var timeObserver: Any?
    @ObservationIgnored private var tokens: [any NSObjectProtocol] = []
    @ObservationIgnored private var rateObservation: NSKeyValueObservation?
    @ObservationIgnored private var lastPaused: Bool?
    @ObservationIgnored private var closed = false
    @ObservationIgnored private var nowPlaying: NowPlaying? {
        didSet { oldValue?.end() }
    }

    private var now: Double { ProcessInfo.processInfo.systemUptime }
    private var position: Double {
        let seconds = player.currentTime().seconds
        return seconds.isFinite ? seconds : 0
    }
    private var paused: Bool { player.timeControlStatus == .paused }

    func start(_ request: PlayRequest, client: ChurnClient?) async {
        self.client = client
        guard let client else {
            return failed(String(localized: "Churn can't be reached."))
        }
        stopObserving()
        isLoading = true
        current = request
        title = request.title
        caption = nil
        track = nil
        do {
            let item = try await client.playback(itemId: request.itemId, quality: .max)
            guard !closed, let url = client.resolve(item.streamUrl) else {
                if !closed { failed(ChurnError.invalidAddress.localizedDescription) }
                return
            }
            let cookies = HTTPCookieStorage.shared.cookies(for: client.baseURL) ?? []
            let asset = AVURLAsset(url: url, options: [AVURLAssetHTTPCookiesKey: cookies])
            let playerItem = AVPlayerItem(asset: asset)
            title = item.seriesName.map { "\($0) · \(item.name)" } ?? item.name
            nowPlaying = NowPlaying(item)
            let itemId = item.id
            reporter = PlaybackReporter(item: item) { kind, report in
                try await client.report(itemId: itemId, kind, report)
            }
            next = item.nextEpisode
            player.replaceCurrentItem(with: playerItem)
            SharePlay.shared.coordinate(player, playing: request)
            try await resume(playerItem, requested: request.startSeconds, saved: item.positionTicks,
                             runtimeTicks: item.runtimeTicks)
            guard !closed else { return }
            isLoading = false
            nowPlaying?.begin(player)
            observe(player, playerItem)
            await applyCaptions(playerItem, tracks: item.subtitles)
            guard !closed else { return }
            player.play()
            await reporter?.start(position: position, now: now)
        } catch {
            guard !closed else { return }
            failed(error.localizedDescription)
        }
    }

    /// Called after installing the item, before playback and progress reporting start.
    func resume(_ item: AVPlayerItem, requested: Double?, saved: Int?, runtimeTicks: Int?) async throws {
        try await Self.waitUntilReady(item)
        guard !closed else { return }
        let start = StartPosition.seconds(requested: requested, saved: saved, runtimeTicks: runtimeTicks)
        if start > 0 {
            let tolerance = CMTime(seconds: 0.5, preferredTimescale: 600)
            await player.seek(to: CMTime(seconds: start, preferredTimescale: 600),
                              toleranceBefore: tolerance, toleranceAfter: tolerance)
        }
    }

    /// Stop, and tell Churn where.
    func close() {
        guard !closed else { return }
        closed = true
        let (reporter, position, now) = (reporter, position, now)
        player.pause()
        stopObserving()
        nowPlaying = nil
        Task { await reporter?.stop(position: position, now: now) }
    }

    private func stopObserving() {
        hideTimestamp?.cancel()
        seekTimestamp = nil
        if let timeObserver { player.removeTimeObserver(timeObserver) }
        timeObserver = nil
        tokens.forEach(NotificationCenter.default.removeObserver)
        tokens = []
        rateObservation?.invalidate()
        rateObservation = nil
    }

    // MARK: Captions

    /// The stream's own subtitles, chosen as the viewer last did; or Churn's
    /// WebVTT track drawn over the video when the stream has none.
    private func applyCaptions(_ item: AVPlayerItem, tracks: [PlaybackSubtitle]) async {
        let settings = CaptionPreference.current
        if let group = try? await item.asset.loadMediaSelectionGroup(for: .legible) {
            let options = group.options.filter { !$0.hasMediaCharacteristic(.containsOnlyForcedSubtitles) }
            if !options.isEmpty {
                let chosen = settings.on
                    ? CaptionPick.best(options, wanted: settings.language,
                                       preferredLanguages: Locale.preferredLanguages,
                                       language: { $0.extendedLanguageTag ?? $0.locale?.identifier },
                                       title: { $0.displayName })
                    : nil
                item.select(chosen, in: group)
                return
            }
        }
        guard settings.on, let pick = CaptionPreference.best(tracks), let client else { return }
        if let text = try? await client.subtitles(pick) { track = CaptionTrack(webVTT: text) }
    }

    // MARK: Following playback

    private func observe(_ player: AVPlayer, _ item: AVPlayerItem) {
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 4),
                                                      queue: .main) { [weak self] time in
            MainActor.assumeIsolated { self?.tick(time.seconds) }
        }
        rateObservation = player.observe(\.timeControlStatus, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in self?.playStateChanged() }
        }
        let center = NotificationCenter.default
        tokens = [
            center.addObserver(forName: AVPlayerItem.timeJumpedNotification, object: item, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    if let seconds = self?.player.currentTime().seconds {
                        self?.showSeekTimestamp(at: seconds)
                    }
                    self?.nowPlaying?.update()
                    self?.reportNow()
                }
            },
            center.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.reachedEnd() }
            },
        ]
    }

    // Observe jumps after the initial resume seek. Read the actual landing
    // time so keyboard, media keys and scrubbing all give the same feedback.
    @discardableResult
    func showSeekTimestamp(at seconds: Double, sleep: @escaping @MainActor (Duration) async throws -> Void = {
        try await Task.sleep(for: $0)
    }) -> Task<Void, Never>? {
        guard let clock = PlayerSeek.clock(seconds) else { return nil }
        hideTimestamp?.cancel()
        seekTimestamp = clock
        hideTimestamp = Task { [weak self] in
            do { try await sleep(.milliseconds(1250)) } catch { return }
            guard !Task.isCancelled else { return }
            self?.seekTimestamp = nil
        }
        return hideTimestamp
    }

    private var lastTick = 0.0

    private func tick(_ seconds: Double) {
        guard seconds.isFinite else { return }
        let text = track?.text(at: seconds)
        if text != caption { caption = text }
        let rounded = (seconds / 10).rounded(.down) * 10
        if rounded != handoffSeconds { handoffSeconds = rounded }
        // Churn hears every second, as from the other apps.
        guard now - lastTick >= 1 else { return }
        lastTick = now
        let (reporter, position, paused, now) = (reporter, position, paused, now)
        Task { await reporter?.tick(position: position, paused: paused, now: now) }
    }

    private func playStateChanged() {
        guard player.timeControlStatus != .waitingToPlayAtSpecifiedRate, paused != lastPaused else { return }
        lastPaused = paused
        nowPlaying?.update()
        reportNow()
    }

    private func reportNow() {
        let (reporter, position, paused, now) = (reporter, position, paused, now)
        Task { await reporter?.changed(position: position, paused: paused, now: now) }
    }

    private func reachedEnd() {
        let (reporter, position, now) = (reporter, position, now)
        Task { await reporter?.stop(position: position, now: now) }
        stopObserving()
        if let next {
            Task { await start(PlayRequest(itemId: next.id, title: next.name), client: client) }
        } else {
            // Nothing follows: let go of Now Playing and the media keys here,
            // since close() does nothing once closed is set.
            player.pause()
            nowPlaying = nil
            closed = true
            ended()
        }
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
}

/// The title in the Mac's Now Playing (Control Center and the menu bar), and
/// the media keys and AirPods' controls while it plays.
@MainActor
private final class NowPlaying {
    private let info: [String: Any]
    private weak var player: AVPlayer?
    private var targets: [(MPRemoteCommand, Any)] = []

    init(_ item: PlaybackItem) {
        var info: [String: Any] = [MPMediaItemPropertyTitle: item.name,
                                   MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.video.rawValue]
        let subtitle = [item.seriesName, Format.episode(item.seasonNumber, item.episodeNumber)]
            .compactMap { $0 }.joined(separator: " · ")
        if !subtitle.isEmpty { info[MPMediaItemPropertyArtist] = subtitle }
        if let runtime = item.runtimeTicks { info[MPMediaItemPropertyPlaybackDuration] = Ticks.seconds(runtime) }
        self.info = info
    }

    func begin(_ player: AVPlayer) {
        self.player = player
        let commands = MPRemoteCommandCenter.shared()
        func on(_ command: MPRemoteCommand, _ action: @escaping @MainActor (MPRemoteCommandEvent) -> Bool) {
            let target = command.addTarget { event in
                MainActor.assumeIsolated { action(event) ? .success : .commandFailed }
            }
            targets.append((command, target))
        }
        on(commands.playCommand) { [weak player] _ in player?.play(); return player != nil }
        on(commands.pauseCommand) { [weak player] _ in player?.pause(); return player != nil }
        on(commands.togglePlayPauseCommand) { [weak player] _ in
            guard let player else { return false }
            player.timeControlStatus == .paused ? player.play() : player.pause()
            return true
        }
        commands.skipForwardCommand.preferredIntervals = [10]
        commands.skipBackwardCommand.preferredIntervals = [10]
        on(commands.skipForwardCommand) { [weak self] _ in self?.jump(by: 10) ?? false }
        on(commands.skipBackwardCommand) { [weak self] _ in self?.jump(by: -10) ?? false }
        on(commands.changePlaybackPositionCommand) { [weak player] event in
            guard let player, let event = event as? MPChangePlaybackPositionCommandEvent else { return false }
            player.seek(to: CMTime(seconds: event.positionTime, preferredTimescale: 600))
            return true
        }
        update()
    }

    private func jump(by seconds: Double) -> Bool {
        guard let player else { return false }
        return PlayerSeek.jump(player, by: seconds)
    }

    /// Where playback is, and whether it's paused; the system counts on from there.
    func update() {
        guard let player else { return }
        var info = info
        let seconds = player.currentTime().seconds
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = seconds.isFinite ? seconds : 0
        info[MPNowPlayingInfoPropertyPlaybackRate] = Double(player.rate)
        let center = MPNowPlayingInfoCenter.default()
        center.nowPlayingInfo = info
        center.playbackState = player.timeControlStatus == .paused ? .paused : .playing
    }

    func end() {
        for (command, target) in targets { command.removeTarget(target) }
        targets = []
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        MPNowPlayingInfoCenter.default().playbackState = .stopped
    }
}
