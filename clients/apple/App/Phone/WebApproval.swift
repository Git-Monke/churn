import AuthenticationServices
import ChurnAPI
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// Churn's sign-in page in a browser sheet. It shares the browser's cookies
/// and passkeys. Churn's one-step page sends the sheet back to the app
/// (`churn://signed-in`) once the device is approved, and `present` returns;
/// the older approve page doesn't, so there the sheet closes when the
/// pairing poll sees the approval (the task is cancelled). Closing the sheet
/// makes `present` throw.
@MainActor
final class WebApproval: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var session: ASWebAuthenticationSession?
    private var continuation: CheckedContinuation<Void, any Error>?

    func present(_ url: URL) async throws {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
                begin(url, continuation)
            }
        } onCancel: {
            Task { @MainActor in self.stop() }
        }
    }

    private func begin(_ url: URL, _ continuation: CheckedContinuation<Void, any Error>) {
        guard !Task.isCancelled else { return continuation.resume(throwing: CancellationError()) }
        self.continuation = continuation
        // On the Mac, AuthenticationServices calls this from its own XPC queue,
        // not the main thread. Written inside this @MainActor class it would be
        // main-actor isolated, and Swift traps when it runs elsewhere, so it is
        // @Sendable (any thread) and hops to the main actor itself.
        let session = ASWebAuthenticationSession(url: url, callback: .customScheme("churn")) { @Sendable [weak self] callbackURL, error in
            // Sent back by Churn: signed in. Anything else is a closed sheet.
            let failure: (any Error)? = error ?? (callbackURL == nil ? CancellationError() : nil)
            Task { @MainActor in self?.finish(failure) }
        }
        session.presentationContextProvider = self
        session.prefersEphemeralWebBrowserSession = false
        self.session = session
        if !session.start() { finish(ChurnError.notHTTP) }
    }

    /// The approval arrived (or signing in was abandoned): close the sheet.
    private func stop() {
        session?.cancel()
        finish(CancellationError())
    }

    private func finish(_ error: (any Error)?) {
        session = nil
        if let error { continuation?.resume(throwing: error) } else { continuation?.resume() }
        continuation = nil
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            #if canImport(UIKit)
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            // A sheet is only started from a window on screen, so a scene is always there.
            return scenes.flatMap(\.windows).first(where: \.isKeyWindow) ?? UIWindow(windowScene: scenes[0])
            #else
            // The window Sign In was clicked in.
            return NSApplication.shared.keyWindow ?? NSApplication.shared.windows.first ?? NSWindow()
            #endif
        }
    }
}
