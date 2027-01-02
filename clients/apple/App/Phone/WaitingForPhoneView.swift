import SwiftUI

/// Signing in from the person's iPhone: this device's code, large, until a
/// phone allows it. The iPhone shows the same code, so the two can be checked.
struct WaitingForPhoneView: View {
    @Environment(PhoneModel.self) private var model
    let code: String

    var body: some View {
        VStack(spacing: 14) {
            Text("Open Churn on your iPhone and allow this \(ThisDevice.name).")
                .multilineTextAlignment(.center)
            Text(verbatim: code)
                .font(.system(size: 44, weight: .semibold, design: .monospaced))
                .tracking(6)
                .foregroundStyle(Brand.peach)
                .textSelection(.enabled)
                .accessibilityLabel(Text("Code \(code.map(String.init).joined(separator: " "))"))
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("Check that your iPhone shows this code.")
                    .foregroundStyle(Brand.quiet)
            }
            .font(.callout)
            Button("Cancel") { model.stopWaitingForPhone() }
                .keyboardShortcut(.cancelAction)
        }
        .frame(maxWidth: .infinity)
    }
}
