import SwiftUI

// The first launch: warm light stirs like cream into coffee, slows and
// settles; the letters of Churn rise into place, and the wordmark glides up
// to become the title of the setup screen (ConnectView). About 3.5 seconds,
// once per Apple TV user; any button skips it.

enum Brand {
    /// The icon's wordmark colour.
    static let peach = Color(red: 1.0, green: 0.878, blue: 0.761)
    static let night = Color(red: 0.067, green: 0.067, blue: 0.067)
    static let wordmarkSize: CGFloat = 96
}

/// "Churn" as the icon draws it, one view per letter so the intro can bring
/// them in one by one. VoiceOver reads it as one word.
struct Wordmark: View {
    /// 0 = letters apart, low and blurred; 1 = set.
    var gathered: Double = 1
    /// Reduce Motion: the letters only fade in, without drifting or blurring.
    var still = false
    var size: CGFloat = Brand.wordmarkSize

    private static let letters = Array("Churn")

    var body: some View {
        let apart = still ? 0 : 1 - gathered
        HStack(spacing: -size * 0.02 + apart * size * 0.28) {
            ForEach(Self.letters.indices, id: \.self) { i in
                // Each letter starts a little after the one before it.
                let local = still ? gathered : min(max(gathered * 1.6 - Double(i) * 0.15, 0), 1)
                let away = still ? 0 : 1 - local
                Text(String(Self.letters[i]))
                    .font(.system(size: size, weight: .heavy, design: .rounded))
                    .foregroundStyle(Brand.peach)
                    .opacity(local)
                    .blur(radius: away * size * 0.18)
                    .offset(y: away * size * 0.35)
            }
        }
        .fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: "Churn"))
        .accessibilityAddTraits(.isHeader)
    }
}

/// The swirl behind the setup screen: stirs while the intro plays, then rests.
struct StirredBackdrop: View {
    /// When the stirring began; nil shows it at rest.
    var stirredAt: Date?
    var reduceMotion = false

    /// How far the stirring has wound down, 0 to 1, at `seconds` after it began.
    static func settle(_ seconds: Double) -> Double { 1 - exp(-seconds / 0.9) }

    var body: some View {
        TimelineView(.animation(paused: stirredAt == nil || reduceMotion)) { context in
            let seconds = stirredAt.map { context.date.timeIntervalSince($0) } ?? 10
            let p = reduceMotion ? 1 : Self.settle(max(seconds, 0))
            ZStack {
                mesh(progress: p, bloom: reduceMotion ? 1 : min(max(seconds, 0) / 1.2, 1))
                spark(seconds: reduceMotion ? 10 : seconds)
            }
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }

    private typealias RGB = (r: Double, g: Double, b: Double)
    private static let night: RGB = (0.067, 0.067, 0.067)
    private static let roast: RGB = (0.16, 0.13, 0.10)
    private static let amber: RGB = (0.62, 0.36, 0.16)
    private static let peach: RGB = (1.0, 0.878, 0.761)

    private static func mix(_ a: RGB, _ b: RGB, _ t: Double) -> Color {
        let t = min(max(t, 0), 1)
        return Color(red: a.r + (b.r - a.r) * t, green: a.g + (b.g - a.g) * t, blue: a.b + (b.b - a.b) * t)
    }

    private func mesh(progress p: Double, bloom: Double) -> some View {
        // A turn and a bit, slowing to a stop. The centre point circles and the
        // edge midpoints are dragged along, so the light swirls.
        let angle = p * 2.4 * .pi
        let radius = 0.14 * (1 - p) + 0.04
        let center = SIMD2<Float>(Float(0.5 + cos(angle) * radius), Float(0.5 + sin(angle) * radius))
        let drag = Float(0.08 * sin(p * .pi))
        let points: [SIMD2<Float>] = [
            [0, 0], [0.5 + drag, 0], [1, 0],
            [0, 0.5 - drag], center, [1, 0.5 + drag],
            [0, 1], [0.5 - drag, 1], [1, 1],
        ]
        // Warm light travels round the edges with the stir, bright while it
        // turns, and settles to an ember on one side.
        let strength = bloom * (0.3 + 0.7 * (1 - p))
        func edge(_ at: Double) -> Color {
            let facing = max(0, cos(angle + .pi * 0.75 - at))
            return Self.mix(Self.roast, Self.amber, strength * facing * facing)
        }
        let core = Self.mix(Self.night, Self.peach, bloom * (0.12 + 0.3 * (1 - p)))
        let colors: [Color] = [
            Brand.night, edge(-.pi / 2), Brand.night,
            edge(.pi), core, edge(0),
            Brand.night, edge(.pi / 2), Brand.night,
        ]
        return MeshGradient(width: 3, height: 3, points: points, colors: colors)
            .opacity(bloom)
            .background(Brand.night)
    }

    /// The first moment: a point of light in the middle that opens out and
    /// gives way to the swirl.
    private func spark(seconds: Double) -> some View {
        let t = min(max(seconds / 1.4, 0), 1)
        let opening = 1 - pow(1 - t, 3)
        let fade = seconds < 0.5 ? seconds / 0.5 : max(0, 1 - (seconds - 0.5) / 1.3)
        return RadialGradient(colors: [Brand.peach.opacity(0.6), Brand.peach.opacity(0)],
                              center: .center, startRadius: 0, endRadius: 40 + opening * 760)
            .opacity(fade)
            .blendMode(.plusLighter)
    }
}

/// Where the intro is: the setup screen reads it to place the wordmark and
/// hold its own content back until the end.
enum IntroStage: Int, Comparable {
    case dark, glow, letters, rising, done
    static func < (a: Self, b: Self) -> Bool { a.rawValue < b.rawValue }
}

/// Plays the intro once per Apple TV user, then stays at `.done`.
@MainActor @Observable
final class IntroPlayer {
    private(set) var stage: IntroStage
    private(set) var stirredAt: Date?
    private var task: Task<Void, Never>?
    private let defaults: UserDefaults
    static let seenKey = "introSeen"

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        stage = defaults.bool(forKey: Self.seenKey) && !Self.preview ? .done : .dark
    }

    /// Debug builds launched with CHURN_INTRO_PREVIEW=1 show the setup screen
    /// with the intro, even on a paired Apple TV, and pair nothing.
    static var preview: Bool {
        #if DEBUG
        ProcessInfo.processInfo.environment["CHURN_INTRO_PREVIEW"] == "1"
        #else
        false
        #endif
    }

    var playing: Bool { stage < .done }

    func play(reduceMotion: Bool) {
        guard playing, task == nil else { return }
        defaults.set(true, forKey: Self.seenKey)
        task = Task {
            if reduceMotion {
                await step(.letters, after: 0.3, .easeInOut(duration: 0.6))
                await step(.done, after: 1.4, .easeInOut(duration: 0.5))
                return
            }
            stirredAt = .now
            await step(.glow, after: 0.15, .easeOut(duration: 1.1))
            await step(.letters, after: 0.55, .spring(response: 1.15, dampingFraction: 1))
            await step(.rising, after: 1.75, .spring(response: 0.9, dampingFraction: 1))
            await step(.done, after: 0.45, .easeOut(duration: 0.6))
        }
    }

    /// Any button: straight to the end, without a jump.
    func skip() {
        guard playing else { return }
        task?.cancel()
        defaults.set(true, forKey: Self.seenKey)
        withAnimation(.easeOut(duration: 0.35)) { stage = .done }
    }

    private func step(_ next: IntroStage, after seconds: Double, _ animation: Animation) async {
        do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
        guard !Task.isCancelled, stage < next else { return }
        withAnimation(animation) { stage = next }
    }
}
