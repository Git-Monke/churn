import AVKit
import ChurnAPI
import ChurnPlayback
import SwiftUI

// The offer over a show's credits: the next episode's still and name, a
// countdown, Play Now and Keep Watching. It uses the player's own content
// proposals, so the video shrinks into the corner while it shows, as in
// Apple's TV app, and the remote behaves as it does there.

/// Hears whether the viewer took the offer.
@MainActor
final class NextEpisodeDelegate: NSObject, @MainActor AVPlayerViewControllerDelegate {
    var episodeLine: String?
    var spokenEpisodeLine: String?
    var presented: () -> Void = {}
    var accepted: () -> Void = {}
    var rejected: () -> Void = {}

    func playerViewController(_ controller: AVPlayerViewController,
                              shouldPresent proposal: AVContentProposal) -> Bool {
        let offer = NextEpisodeOfferController()
        offer.episodeLine = episodeLine
        offer.spokenEpisodeLine = spokenEpisodeLine
        controller.contentProposalViewController = offer
        presented()
        return true
    }

    func playerViewController(_ controller: AVPlayerViewController, didAccept proposal: AVContentProposal) {
        accepted()
    }

    func playerViewController(_ controller: AVPlayerViewController, didReject proposal: AVContentProposal) {
        rejected()
    }
}

/// What shows beside the shrunken video. It counts down itself: the player's
/// own countdown runs from the end of the episode, so over long credits it
/// would wait far longer than the ten seconds the offer promises.
final class NextEpisodeOfferController: AVContentProposalViewController {
    var episodeLine: String?
    var spokenEpisodeLine: String?
    private var hosting: UIHostingController<NextEpisodeOffer>?
    private var countdown: Task<Void, Never>?

    private static let margin: CGFloat = 90

    /// The video keeps the left half of the screen.
    override var preferredPlayerViewFrame: CGRect {
        let width = view.bounds.width * 0.55
        return CGRect(x: Self.margin, y: (view.bounds.height - width * 9 / 16) / 2,
                      width: width, height: width * 9 / 16)
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        guard hosting == nil, let proposal = contentProposal else { return }
        // Clear, so the shrunken video shows through; the player is black around it.
        view.backgroundColor = .clear
        let startsAt = Date.now.addingTimeInterval(NextUp.countdown)
        let offer = NextEpisodeOffer(
            title: proposal.title, episodeLine: episodeLine, spokenEpisodeLine: spokenEpisodeLine,
            image: proposal.previewImage,
            startsAt: startsAt,
            playNow: { [weak self] in self?.dismissContentProposal(for: .accept, animated: true) },
            keepWatching: { [weak self] in self?.dismissContentProposal(for: .reject, animated: true) })
        let hosting = UIHostingController(rootView: offer)
        hosting.view.backgroundColor = .clear
        addChild(hosting)
        view.addSubview(hosting.view)
        let left = preferredPlayerViewFrame.maxX + 70
        hosting.view.frame = CGRect(x: left, y: 0, width: view.bounds.width - left - Self.margin,
                                    height: view.bounds.height)
        hosting.didMove(toParent: self)
        self.hosting = hosting
        countdown = Task { [weak self] in
            try? await Task.sleep(for: .seconds(NextUp.countdown))
            guard !Task.isCancelled else { return }
            self?.dismissContentProposal(for: .accept, animated: true, completion: nil)
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        countdown?.cancel()
    }

    override var preferredFocusEnvironments: [any UIFocusEnvironment] {
        hosting.map { [$0.view] } ?? []
    }
}

struct NextEpisodeOffer: View {
    let title: String
    let episodeLine: String?
    let spokenEpisodeLine: String?
    let image: UIImage?
    let startsAt: Date?
    let playNow: () -> Void
    let keepWatching: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            Text("Up Next").font(.headline).foregroundStyle(.secondary)
            if let image {
                Image(uiImage: image).resizable().aspectRatio(contentMode: .fill)
                    .frame(width: 560, height: 315)
                    .clipShape(.rect(cornerRadius: 16))
                    .accessibilityHidden(true)
            }
            if let episodeLine {
                Text(verbatim: episodeLine).font(.callout).foregroundStyle(.secondary)
                    .accessibilityLabel(Text(verbatim: spokenEpisodeLine ?? episodeLine))
            }
            Text(verbatim: title).font(.title2).fontWeight(.semibold).lineLimit(2)
            if let startsAt {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    let seconds = max(0, Int(startsAt.timeIntervalSince(context.date).rounded(.up)))
                    Text("Starts in \(seconds) seconds").font(.callout).foregroundStyle(.secondary)
                        .monospacedDigit()
                }
            }
            HStack(spacing: 30) {
                Button("Play Now", systemImage: "play.fill", action: playNow)
                Button("Keep Watching", action: keepWatching)
            }
            .padding(.top, 10)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}
