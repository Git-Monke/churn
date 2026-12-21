import CoreImage.CIFilterBuiltins
import SwiftUI

/// First launch: where Churn is, then a code to approve from a phone. The very
/// first time, the intro plays over it and hands it the wordmark (Intro.swift).
struct ConnectView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var intro = IntroPlayer()
    /// Where the title sits in this screen, so the intro's wordmark can start
    /// in the middle and glide there.
    @State private var titleFrame: CGRect = .zero
    @State private var screen: CGSize = .zero

    var body: some View {
        ZStack {
            StirredBackdrop(stirredAt: intro.stirredAt, reduceMotion: reduceMotion)
            form
                .disabled(intro.playing)
            if intro.playing { skipCatcher }
        }
        .coordinateSpace(.named(Self.space))
        .onGeometryChange(for: CGSize.self) { $0.size } action: { screen = $0 }
        .onAppear { intro.play(reduceMotion: reduceMotion) }
    }

    private static let space = "connect"

    private var form: some View {
        HStack(alignment: .center, spacing: 120) {
            VStack(alignment: .leading, spacing: 32) {
                title
                Group {
                    switch model.phase {
                    case let .pairing(code, approveURL):
                        PairingPanel(code: code, approveURL: approveURL)
                    default:
                        if model.discovering {
                            HStack(spacing: 24) {
                                ProgressView()
                                Text("Looking for Churn…").font(.title3).foregroundStyle(.secondary)
                            }
                            Button("Enter the Address") { model.stopDiscovering() }
                        } else {
                            addressForm
                        }
                    }
                    if let message = model.message {
                        Text(message).foregroundStyle(.red).font(.callout)
                    }
                }
                .modifier(Arriving(shown: intro.stage == .done, still: reduceMotion))
            }
            .frame(maxWidth: 900, alignment: .leading)
            qrCode
        }
        .padding(.horizontal, 80)
        .padding(.vertical, 60)
    }

    @ViewBuilder private var addressForm: some View {
        @Bindable var model = model
        Text("Enter the address you use for Churn in a browser.")
            .font(.title3)
            .foregroundStyle(.secondary)
        TextField("churn.example.ts.net", text: $model.address)
            .textContentType(.URL)
            .keyboardType(.URL)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .onSubmit { model.connect() }
        Button("Continue") { model.connect() }
            .disabled(model.address.trimmingCharacters(in: .whitespaces).isEmpty)
    }

    @ViewBuilder private var qrCode: some View {
        if case .pairing = model.phase, let qr = model.pairingQR {
            Image(uiImage: qr)
                .interpolation(.none)
                .resizable()
                .frame(width: 420, height: 420)
                .padding(24)
                .background(.white, in: .rect(cornerRadius: 24))
                .accessibilityLabel("QR code that opens the approval page")
                .modifier(Arriving(shown: intro.stage == .done, still: reduceMotion))
        }
    }

    /// The wordmark: laid out as the title, drawn in the middle of the screen
    /// and larger until the intro lets it rise.
    private var title: some View {
        Wordmark()
            .hidden()
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.space)) } action: { titleFrame = $0 }
            .overlay {
                // With Reduce Motion it fades in where it stays.
                let centred = intro.stage < .rising && !reduceMotion
                Wordmark(gathered: intro.stage >= .letters ? 1 : 0, still: reduceMotion)
                    .scaleEffect(centred ? 1.9 : 1)
                    .offset(centred ? CGSize(width: screen.width / 2 - titleFrame.midX,
                                             height: screen.height / 2 - titleFrame.midY) : .zero)
            }
    }

    /// While the intro plays it holds the focus, so any button skips it rather
    /// than reaching the form, and Menu doesn't leave the app.
    private var skipCatcher: some View {
        Color.clear
            .contentShape(.rect)
            .focusable()
            .focusEffectDisabled()
            .onTapGesture { intro.skip() }
            .onMoveCommand { _ in intro.skip() }
            .onPlayPauseCommand { intro.skip() }
            .onExitCommand { intro.skip() }
            .ignoresSafeArea()
            .accessibilityLabel(Text("Skip intro"))
    }
}

/// The setup screen's own content: held back, then rising gently into place.
private struct Arriving: ViewModifier {
    let shown: Bool
    var still = false
    func body(content: Content) -> some View {
        content.opacity(shown ? 1 : 0).offset(y: shown || still ? 0 : 28)
    }
}

/// The code to approve, while the app waits for approval.
struct PairingPanel: View {
    @Environment(AppModel.self) private var model
    let code: String
    let approveURL: URL?

    var body: some View {
        VStack(alignment: .leading, spacing: 32) {
            Text("Open Churn on your iPhone or Mac to sign in this TV. Or scan the code with your phone, or approve this code in Churn:")
                .font(.title3)
                .foregroundStyle(.secondary)
            Text(code)
                .font(.system(size: 120, weight: .bold, design: .monospaced))
                .accessibilityLabel(code.map(String.init).joined(separator: " "))
            if let approveURL {
                Text(approveURL.absoluteString).font(.callout).foregroundStyle(.secondary)
            }
            HStack(spacing: 24) {
                ProgressView()
                Text("Waiting for approval…").foregroundStyle(.secondary)
            }
            Button("Cancel") { model.cancelPairing() }
        }
    }
}

enum QRCode {
    /// One context for the app: making a CIContext is expensive.
    private static let context = CIContext()

    static func image(for text: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage,
              let cgImage = context.createCGImage(output, from: output.extent) else { return nil }
        return UIImage(cgImage: cgImage)
    }
}
