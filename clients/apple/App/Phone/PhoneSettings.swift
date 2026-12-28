import ChurnAPI
import SwiftUI

/// Settings on iPhone and iPad, from the account menu: the account and Churn,
/// playback, notifications, and Churn's own settings on the web for admins.
/// The same choices as the Mac's Settings window and the TV's Settings tab.
struct PhoneSettings: View {
    @Environment(PhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var captions = CaptionsChoice.shared
    @AppStorage("streamingQuality") private var streamingQuality = PlaybackQuality.max.rawValue

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("Churn") {
                        Text(verbatim: model.client?.baseURL.host() ?? String(localized: "Not signed in"))
                    }
                    LabeledContent("Signed in as") {
                        Text(verbatim: model.user?.name ?? "—")
                    }
                    Button("Sign Out", role: .destructive) {
                        dismiss()
                        model.signOut()
                    }
                    .disabled(model.phase != .ready)
                } header: {
                    Text("Account")
                } footer: {
                    Text("This device has its own sign-in. Remove it from Churn's list of paired devices to sign it out from anywhere.")
                }

                Section {
                    Picker("Quality", selection: $streamingQuality) {
                        ForEach(PlaybackQuality.allCases, id: \.rawValue) { quality in
                            Text(quality.label).tag(quality.rawValue)
                        }
                    }
                    Toggle("Captions", isOn: captions.binding)
                } header: {
                    Text("Playback")
                } footer: {
                    Text("Max keeps the original picture and only converts it when the format needs it; High, Medium and Low transcode video on the server. In your preferred language for captions. Changes apply to what plays next.")
                }

                if let client = model.client { DownloadQualitySection(client: client) }
                Section {
                    Button("Notification Settings") {
                        if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
                    }
                } header: {
                    Text("Notifications")
                } footer: {
                    Text("Churn tells you when something you got is ready to watch, and asks before a new device signs in.")
                }

                if model.user?.isAdmin == true, let base = model.client?.baseURL, let web = WebSettings.url(for: base) {
                    Section {
                        Link("Open Churn Settings", destination: web)
                    } header: {
                        Text("Churn on the Web")
                    } footer: {
                        Text("Settings for the whole household, like the TMDB key that finds more from an actor, are changed on the web by an admin.")
                    }
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}
