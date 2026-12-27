import ChurnAPI
import SwiftUI

extension View {
    /// Offers to sign in a TV that is showing its code, as this app's person.
    func signsInWaitingDevices() -> some View { modifier(WaitingDevicePrompt()) }
}

/// "Sign in Living Room TV?": shown when a TV (or another device) is waiting
/// to be signed in. Allowing asks for Face ID, Touch ID or the passcode first.
private struct WaitingDevicePrompt: ViewModifier {
    @Environment(PhoneModel.self) private var model

    func body(content: Content) -> some View {
        content
            .alert(
                Text("Sign in \(model.waitingDevice?.deviceName ?? "")?"),
                // Every way out is a button, which answers (Escape is Not Now).
                isPresented: Binding(get: { model.waitingDevice != nil }, set: { _ in }),
                presenting: model.waitingDevice
            ) { device in
                Button("Sign In") { model.allow(device) }
                    .keyboardShortcut(.defaultAction)
                Button("Don't Allow", role: .destructive) { model.deny(device) }
                Button("Not Now", role: .cancel) { model.putOff(device) }
            } message: { device in
                Text(message(for: device))
            }
            .alert(
                Text("Couldn't Sign In"),
                isPresented: Binding(get: { model.deviceProblem != nil }, set: { if !$0 { model.deviceProblem = nil } })
            ) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(verbatim: model.deviceProblem ?? "")
            }
    }

    private func message(for device: WaitingDevice) -> String {
        let code = device.code
        let check: String
        if let name = model.user?.name {
            check = String(localized: "Check that it shows the code \(code). It will sign in as \(name).")
        } else {
            check = String(localized: "Check that it shows the code \(code).")
        }
        guard model.isNearby(device) else { return check }
        return String(localized: "It's on this Wi-Fi.") + " " + check
    }
}
