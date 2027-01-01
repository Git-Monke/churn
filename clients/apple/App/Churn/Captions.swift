import AVKit
import ChurnAPI
import ChurnPlayback
import MediaAccessibility
import UIKit

/// Captions for one title in the system player.
///
/// When the stream carries subtitle tracks (Churn's HLS streams do), the
/// player's own subtitle menu shows them and this only applies the viewer's
/// choice and remembers changes. When it doesn't, or for a download (`preferDrawn`,
/// whose HLS subtitle tracks would point at remote URLs), this draws the chosen
/// WebVTT track over the video, and on Apple TV adds a Subtitles menu to the player's controls.
@MainActor
final class CaptionsDriver {
    private let player: AVPlayer
    private let item: AVPlayerItem
    private weak var controller: AVPlayerViewController?
    private let tracks: [PlaybackSubtitle]
    private let load: ((PlaybackSubtitle) async throws -> String)?
    /// A download's saved captions, used when nothing can be fetched.
    private let saved: CaptionTrack?
    /// Draw `saved` over the picture even if the asset lists subtitle tracks
    /// (a download's HLS subtitle tracks point at remote URLs, not local files).
    private let preferDrawn: Bool

    private var group: AVMediaSelectionGroup?
    private var shown: PlaybackSubtitle?
    private var track: CaptionTrack?
    private var cache: [Int: CaptionTrack] = [:]
    private var view: CaptionView?
    private var timeObserver: Any?
    private var tokens: [any NSObjectProtocol] = []
    private var videoBoundsObservation: NSKeyValueObservation?

    init(player: AVPlayer, item: AVPlayerItem, controller: AVPlayerViewController,
         tracks: [PlaybackSubtitle], saved: String? = nil, preferDrawn: Bool = false,
         load: ((PlaybackSubtitle) async throws -> String)? = nil) {
        self.player = player
        self.item = item
        self.controller = controller
        self.tracks = tracks
        self.saved = saved.map(CaptionTrack.init(webVTT:))
        self.preferDrawn = preferDrawn
        self.load = load
    }

    func start() async {
        let inStream = try? await item.asset.loadMediaSelectionGroup(for: .legible)
        if preferDrawn {
            if let group = inStream, !group.options.isEmpty {
                // Never let AVPlayer select a download's remote subtitle renditions:
                // fetching them fails offline and stalls playback. Draw captions instead.
                self.group = group
                item.select(nil, in: group)
                tokens.append(NotificationCenter.default.addObserver(
                    forName: AVPlayerItem.mediaSelectionDidChangeNotification, object: item, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated { self?.preferDrawnSelection() }
                })
            }
        } else if let group = inStream,
                  !group.options.filter({ !$0.hasMediaCharacteristic(.containsOnlyForcedSubtitles) }).isEmpty {
            self.group = group
            applyInStream()
            tokens.append(NotificationCenter.default.addObserver(
                forName: AVPlayerItem.mediaSelectionDidChangeNotification, object: item, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.rememberInStreamChoice() }
            })
            return
        }
        guard !tracks.isEmpty || saved != nil, let overlay = controller?.contentOverlayView else { return }
        let view = CaptionView()
        overlay.addSubview(view)
        view.pin(to: overlay)
        self.view = view
        #if os(iOS)
        // Keep the captions on the picture, not on the bars around it.
        videoBoundsObservation = controller?.observe(\.videoBounds, options: [.initial, .new]) { [weak view] controller, _ in
            MainActor.assumeIsolated { view?.videoRect = controller.videoBounds }
        }
        #endif
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 10), queue: .main) { [weak self] time in
            MainActor.assumeIsolated { self?.show(at: time.seconds) }
        }
        tokens.append(NotificationCenter.default.addObserver(forName: CaptionPreference.changed, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { _ = Task { await self?.applyDrawn() } }
        })
        await applyDrawn()
    }

    func stop() {
        if let timeObserver { player.removeTimeObserver(timeObserver) }
        timeObserver = nil
        tokens.forEach(NotificationCenter.default.removeObserver)
        tokens = []
        videoBoundsObservation = nil
        view?.removeFromSuperview()
    }

    // MARK: In the stream

    private func applyInStream() {
        guard let group else { return }
        let options = group.options.filter { !$0.hasMediaCharacteristic(.containsOnlyForcedSubtitles) }
        let settings = CaptionPreference.current
        let chosen = settings.on
            ? CaptionPick.best(options, wanted: settings.language, preferredLanguages: Locale.preferredLanguages,
                               language: { $0.extendedLanguageTag ?? $0.locale?.identifier },
                               title: { $0.displayName })
            : nil
        item.select(chosen, in: group)
    }

    /// The viewer picked in the player's own menu: next time starts that way.
    private func rememberInStreamChoice() {
        guard let group else { return }
        let option = item.currentMediaSelection.selectedMediaOption(in: group)
            .flatMap { $0.hasMediaCharacteristic(.containsOnlyForcedSubtitles) ? nil : $0 }
        var next = CaptionPreference.current
        next.on = option != nil
        if let tag = option?.extendedLanguageTag ?? option?.locale?.identifier { next.language = tag }
        if next != CaptionPreference.current { CaptionPreference.current = next }
    }

    /// A pick in the player's own subtitle menu on a download turns drawn captions
    /// on rather than selecting an HLS track fetched over the network.
    private func preferDrawnSelection() {
        guard let group, item.currentMediaSelection.selectedMediaOption(in: group) != nil else { return }
        item.select(nil, in: group)
        var next = CaptionPreference.current
        next.on = true
        if next != CaptionPreference.current { CaptionPreference.current = next }
    }

    // MARK: Drawn over the video

    private func applyDrawn() async {
        let settings = CaptionPreference.current
        updateMenu()
        guard settings.on else {
            shown = nil
            track = nil
            view?.text = nil
            return
        }
        guard let pick = CaptionPreference.best(tracks), let load else {
            // A download: its saved track is the only one.
            track = saved
            return
        }
        shown = pick
        if let cached = cache[pick.index] {
            track = cached
            return
        }
        do {
            let fetched = CaptionTrack(webVTT: try await load(pick))
            cache[pick.index] = fetched
            if shown == pick { track = fetched }
        } catch {
            track = saved
        }
    }

    private func show(at seconds: Double) {
        guard seconds.isFinite else { return }
        view?.text = track?.text(at: seconds)
    }

    /// Apple TV: Off and each track, in the player's own controls. iPhone has
    /// no such place; its control is on the title page.
    private func updateMenu() {
        #if os(tvOS)
        guard let controller, !tracks.isEmpty || saved != nil else { return }
        let settings = CaptionPreference.current
        var children: [UIMenuElement] = [
            UIAction(title: String(localized: "Off"), state: settings.on ? .off : .on) { _ in
                var next = CaptionPreference.current
                next.on = false
                CaptionPreference.current = next
            },
        ]
        if tracks.isEmpty {
            children.append(UIAction(title: String(localized: "On"), state: settings.on ? .on : .off) { _ in
                var next = CaptionPreference.current
                next.on = true
                CaptionPreference.current = next
            })
        } else {
            let current = settings.on ? CaptionPreference.best(tracks) : nil
            for track in tracks {
                children.append(UIAction(title: Self.label(track), state: track == current ? .on : .off) { _ in
                    CaptionPreference.current = CaptionSettings(on: true, language: track.language)
                })
            }
        }
        let menu = UIMenu(title: String(localized: "Subtitles"), image: UIImage(systemName: "captions.bubble"),
                          options: .singleSelection, children: children)
        controller.transportBarCustomMenuItems = [menu]
        #endif
    }

    static func label(_ track: PlaybackSubtitle) -> String {
        if let title = track.title, !title.isEmpty { return title }
        if let language = track.language, let code = CaptionPick.code(language),
           let name = Locale.current.localizedString(forLanguageCode: code) {
            return name
        }
        return String(localized: "Track \(track.index)")
    }
}

/// White text on a dark band, low in the picture, sized for the screen.
final class CaptionView: UIView {
    private let label = UILabel()
    private let band = UIView()
    /// The picture's rectangle in this view; empty means all of it.
    var videoRect: CGRect = .zero { didSet { if videoRect != oldValue { setNeedsLayout() } } }

    var text: String? {
        get { label.text }
        set {
            guard newValue != label.text else { return }
            label.text = newValue
            band.isHidden = newValue == nil
            setNeedsLayout()
        }
    }

    #if os(tvOS)
    private let padding = UIEdgeInsets(top: 8, left: 20, bottom: 8, right: 20)
    #else
    private let padding = UIEdgeInsets(top: 4, left: 10, bottom: 4, right: 10)
    #endif

    init() {
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        translatesAutoresizingMaskIntoConstraints = false
        band.backgroundColor = UIColor.black.withAlphaComponent(0.7)
        band.layer.cornerRadius = 6
        band.layer.cornerCurve = .continuous
        band.isHidden = true
        label.numberOfLines = 0
        label.textAlignment = .center
        label.textColor = .white
        #if os(tvOS)
        label.font = .systemFont(ofSize: 46, weight: .semibold)
        #else
        label.font = UIFontMetrics(forTextStyle: .title3).scaledFont(for: .systemFont(ofSize: 20, weight: .semibold))
        label.adjustsFontForContentSizeCategory = true
        #endif
        addSubview(band)
        band.addSubview(label)
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (view: CaptionView, _) in
            view.setNeedsLayout()
        }
    }

    required init?(coder: NSCoder) { fatalError("not from a storyboard") }

    func pin(to overlay: UIView) {
        NSLayoutConstraint.activate([
            leadingAnchor.constraint(equalTo: overlay.leadingAnchor),
            trailingAnchor.constraint(equalTo: overlay.trailingAnchor),
            topAnchor.constraint(equalTo: overlay.topAnchor),
            bottomAnchor.constraint(equalTo: overlay.bottomAnchor),
        ])
    }

    /// Centred on the picture, at most 85% of its width, its bottom a tenth
    /// of the way up the picture.
    override func layoutSubviews() {
        super.layoutSubviews()
        let picture = videoRect.isEmpty ? bounds : videoRect
        let maxText = picture.width * 0.85 - padding.left - padding.right
        guard maxText > 0 else { return }
        let size = label.sizeThatFits(CGSize(width: maxText, height: .greatestFiniteMagnitude))
        let text = CGSize(width: min(ceil(size.width), maxText), height: ceil(size.height))
        let bandSize = CGSize(width: text.width + padding.left + padding.right,
                              height: text.height + padding.top + padding.bottom)
        let bottom = picture.maxY - picture.height * 0.1
        band.frame = CGRect(x: picture.midX - bandSize.width / 2, y: max(picture.minY, bottom - bandSize.height),
                            width: bandSize.width, height: bandSize.height)
        label.frame = CGRect(x: padding.left, y: padding.top, width: text.width, height: text.height)
    }
}
