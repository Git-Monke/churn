import ChurnAPI
import SwiftUI

/// Finding Churn and signing in. The intro plays once, as on the TV, and the
/// wordmark settles at the top; below it, whatever this step needs.
struct SignInView: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var intro = IntroPlayer()
    @State private var approval = WebApproval()
    @FocusState private var addressFocused: Bool

    var body: some View {
        ZStack {
            StirredBackdrop(stirredAt: intro.stirredAt, reduceMotion: reduceMotion)
                .ignoresSafeArea()
            VStack(spacing: 0) {
                Spacer()
                VStack(spacing: 14) {
                    Wordmark(gathered: intro.stage >= .letters ? 1 : 0, still: reduceMotion, size: 64)
                    Text("Your movies and shows, and new ones on the way.")
                        .font(.title3)
                        .multilineTextAlignment(.center)
                        .foregroundStyle(Brand.peach.opacity(0.75))
                        .opacity(intro.stage >= .rising ? 1 : 0)
                }
                .padding(.horizontal, 32)
                Spacer()
                step
                    // A form's width on a large screen, not the whole window.
                    .frame(maxWidth: 480)
                    .padding(.horizontal, 24)
                    .padding(.bottom, 12)
                    .opacity(intro.stage >= .done ? 1 : 0)
                    .animation(.smooth, value: model.phase)
            }
        }
        .preferredColorScheme(.dark)
        .contentShape(.rect)
        .onTapGesture { intro.skip() }
        .onAppear { intro.play(reduceMotion: reduceMotion) }
    }

    @ViewBuilder private var step: some View {
        VStack(spacing: 16) {
            if let message = model.message {
                Label(message, systemImage: "exclamationmark.circle")
                    .font(.footnote)
                    .foregroundStyle(.orange)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .transition(.opacity)
            }
            switch model.phase {
            case .launching, .finding, .ready:
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Looking for Churn…").foregroundStyle(Brand.quiet)
                }
                .frame(height: 52)
            case .address:
                addressForm
            case let .signIn(url):
                signInButton(url)
            case let .approving(url):
                VStack(spacing: 12) {
                    signInButton(url, waiting: true)
                    Text("Continue in Churn's page to finish.")
                        .font(.footnote).foregroundStyle(Brand.quiet)
                }
            case let .waitingForPhone(_, code):
                WaitingForPhoneView(code: code)
            }
        }
    }

    private func signInButton(_ url: URL, waiting: Bool = false) -> some View {
        VStack(spacing: 14) {
            Button {
                model.signIn(presenting: approval)
            } label: {
                Group {
                    if waiting {
                        ProgressView().tint(Brand.night)
                    } else {
                        Label("Sign In with Passkey", systemImage: "person.badge.key.fill")
                    }
                }
                .font(.headline)
                .frame(maxWidth: .infinity)
                .frame(height: 30)
            }
            .buttonStyle(.glassProminent)
            .tint(Brand.peach)
            .foregroundStyle(Brand.night)
            .controlSize(.large)
            .disabled(waiting)
            HStack(spacing: 4) {
                Image(systemName: "server.rack").imageScale(.small)
                Text(verbatim: url.host() ?? url.absoluteString)
                Text(verbatim: "·")
                Button("Change") { model.changeServer() }
                    .disabled(waiting)
            }
            .font(.footnote)
            .foregroundStyle(Brand.quiet)
        }
    }

    private var addressForm: some View {
        @Bindable var model = model
        return VStack(alignment: .leading, spacing: 12) {
            Text("Where is your Churn?")
                .font(.headline)
            TextField("churn.example.net", text: $model.address)
                .textContentType(.URL)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .focused($addressFocused)
                .onSubmit { Task { await model.connect() } }
                .padding(.horizontal, 16)
                .frame(height: 52)
                .glassEffect(.regular.interactive(), in: .capsule)
            Text("The address you open Churn at in Safari. On a tailnet, “churn” is usually enough.")
                .font(.footnote)
                .foregroundStyle(Brand.quiet)
            Button {
                Task { await model.connect() }
            } label: {
                Text("Continue").font(.headline).frame(maxWidth: .infinity).frame(height: 30)
            }
            .buttonStyle(.glassProminent)
            .tint(Brand.peach)
            .foregroundStyle(Brand.night)
            .controlSize(.large)
            .disabled(model.address.trimmingCharacters(in: .whitespaces).isEmpty)
        }
    }
}
