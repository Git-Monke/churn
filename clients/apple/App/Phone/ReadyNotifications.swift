import ChurnAPI
import Observation
import UserNotifications
#if os(iOS)
import BackgroundTasks
import UIKit
#else
import AppKit
#endif

/// "Ready to watch" notifications: one per title that arrives, with its
/// poster. Permission is asked the first time someone gets a title, when the
/// reason is plain. While the app is closed, a background refresh looks now
/// and then (iOS decides when) as long as something is on its way.
@MainActor @Observable
final class ReadyNotifications: NSObject, UNUserNotificationCenterDelegate {
    static let shared = ReadyNotifications()
    /// The background refresh's identifier, also listed in Info.plist.
    static let refreshTask = "org.example.churn.ready"

    /// The On Its Way entry a tapped notice asked to open.
    var opened: String?

    private var center: UNUserNotificationCenter { .current() }

    /// Asks once, the first time it matters.
    func askIfNeeded() async {
        guard await center.notificationSettings().authorizationStatus == .notDetermined else { return }
        _ = try? await center.requestAuthorization(options: [.alert, .sound])
    }

    func post(_ arrivals: [Arrival], image: (String?) -> URL?) async {
        guard !arrivals.isEmpty,
              await center.notificationSettings().authorizationStatus == .authorized else { return }
        for arrival in arrivals {
            let notice = ReadyNotice(arrival)
            let content = Self.content(notice)
            if let url = image(notice.imageUrl), let poster = await Self.poster(url, id: notice.id) {
                content.attachments = [poster]
            }
            try? await center.add(UNNotificationRequest(identifier: notice.id, content: content, trigger: nil))
        }
    }

    /// Arrivals respect Focus. Reserve Time Sensitive delivery for VPN warnings.
    static func content(_ notice: ReadyNotice) -> UNMutableNotificationContent {
        let content = UNMutableNotificationContent()
        content.title = notice.title
        content.body = notice.body
        content.sound = .default
        content.threadIdentifier = ReadyNotice.thread
        content.interruptionLevel = .active
        return content
    }

    /// Clears notices already seen in On Its Way, or after signing out.
    func clear() {
        center.getDeliveredNotifications { delivered in
            let ids = delivered.map(\.request.identifier).filter { $0.hasPrefix(ReadyNotice.prefix) }
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ids)
        }
    }

    /// The poster, saved where the notification can take it (it moves the file).
    private static func poster(_ url: URL, id: String) async -> UNNotificationAttachment? {
        // URLSession.shared sends Churn's session cookie, which signing in set.
        guard let (data, response) = try? await URLSession.shared.data(from: url),
              (response as? HTTPURLResponse)?.statusCode == 200, Self.isImage(data) else { return nil }
        let file = FileManager.default.temporaryDirectory
            .appending(path: "\(id.replacingOccurrences(of: ":", with: "-"))-\(UUID().uuidString).jpg")
        guard (try? data.write(to: file)) != nil else { return nil }
        return try? UNNotificationAttachment(identifier: "poster", url: file)
    }

    private static func isImage(_ data: Data) -> Bool {
        #if os(iOS)
        UIImage(data: data) != nil
        #else
        NSImage(data: data) != nil
        #endif
    }

    // MARK: Background checks

    /// Asks iOS for a look in a while; nothing is asked while nothing is on
    /// its way. A Mac app keeps looking for as long as it runs (the menu bar's
    /// On Its Way), so there is nothing to schedule there.
    func scheduleCheck(waiting: Bool) {
        #if os(iOS)
        guard waiting else {
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.refreshTask)
            return
        }
        let request = BGAppRefreshTaskRequest(identifier: Self.refreshTask)
        request.earliestBeginDate = .now.addingTimeInterval(15 * 60)
        try? BGTaskScheduler.shared.submit(request)
        #endif
    }

    // MARK: UNUserNotificationCenterDelegate

    /// While the app is open, still show it: the title may be on another tab.
    /// A "Sign in Living Room TV?" alert isn't shown: the app asks itself.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification)
        async -> UNNotificationPresentationOptions {
        if RemotePush.isSignInAlert(notification.request.content.userInfo) {
            await MainActor.run { RemotePush.shared.signInAlert() }
            return []
        }
        return [.banner, .list, .sound]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            didReceive response: UNNotificationResponse) async {
        let userInfo = response.notification.request.content.userInfo
        if RemotePush.isSignInAlert(userInfo) {
            // Sign In or Don't Allow on the alert: iOS has already had the
            // phone unlocked. A plain tap opens the app's own prompt.
            if let allow = RemotePush.answer(response.actionIdentifier),
               let device = RemotePush.device(userInfo) {
                await RemotePush.handle(device, allow: allow)
            } else {
                await MainActor.run { RemotePush.shared.signInAlert() }
            }
            return
        }
        guard let key = ReadyNotice.key(fromId: response.notification.request.identifier) else { return }
        await MainActor.run { opened = key }
    }
}

/// Churn uses the app token for VPN alerts and, on iOS, TV sign-in prompts.
@MainActor
final class RemotePush: RemotePushing {
    static let shared = RemotePush()

    var tokenChanged: @MainActor (Data) async -> Void = { _ in }
    var signInAlert: @MainActor () -> Void = {}
    var answered: @MainActor (WaitingDevice, Bool) async -> Void = { _, _ in }

    /// Churn's sign-in alerts name this category.
    nonisolated static let category = "CHURN_SIGN_IN"
    nonisolated static let allowAction = "CHURN_SIGN_IN_ALLOW"
    nonisolated static let denyAction = "CHURN_SIGN_IN_DENY"

    /// Sign In and Don't Allow on the alert. Both need the phone unlocked
    /// (Face ID, Touch ID or the passcode) before the app hears them.
    static func registerCategories() {
        let allow = UNNotificationAction(identifier: allowAction, title: String(localized: "Sign In"),
                                         options: [.authenticationRequired])
        let deny = UNNotificationAction(identifier: denyAction, title: String(localized: "Don't Allow"),
                                        options: [.authenticationRequired, .destructive])
        let signIn = UNNotificationCategory(identifier: category, actions: [allow, deny], intentIdentifiers: [])
        UNUserNotificationCenter.current().setNotificationCategories([signIn])
    }

    static func handle(_ device: WaitingDevice, allow: Bool) async {
        await shared.answered(device, allow)
    }

    /// true for Sign In, false for Don't Allow, nil for anything else (a tap).
    nonisolated static func answer(_ actionIdentifier: String) -> Bool? {
        switch actionIdentifier {
        case allowAction: true
        case denyAction: false
        default: nil
        }
    }

    /// The device an alert is about, from Churn's `churnSignIn`.
    nonisolated static func device(_ userInfo: [AnyHashable: Any]) -> WaitingDevice? {
        guard let info = userInfo["churnSignIn"] as? [String: Any], let code = info["code"] as? String,
              !code.isEmpty else { return nil }
        let name = info["deviceName"] as? String
        return WaitingDevice(code: code, deviceName: name?.isEmpty == false ? name! : String(localized: "the TV"),
                             expiresAt: "")
    }

    func register() {
        #if os(iOS)
        // iOS answers through the app delegate, every launch.
        UIApplication.shared.registerForRemoteNotifications()
        #elseif os(macOS) && !DEBUG
        NSApplication.shared.registerForRemoteNotifications()
        #endif
    }

    func received(_ token: Data) {
        Task { await tokenChanged(token) }
    }

    /// Churn marks its sign-in alerts with the code they're about.
    nonisolated static func isSignInAlert(_ userInfo: [AnyHashable: Any]) -> Bool {
        userInfo["churnSignIn"] != nil
    }
}

#if os(iOS)
/// Sets the notification delegate before launch finishes, so a tap that
/// launches the app is heard.
final class PhoneAppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = ReadyNotifications.shared
        RemotePush.registerCategories()
        return true
    }

    func application(_ application: UIApplication,
                     didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        RemotePush.shared.received(deviceToken)
    }

    func application(_ application: UIApplication,
                     handleEventsForBackgroundURLSession identifier: String,
                     completionHandler: @escaping () -> Void) {
        BackgroundSessionEvents.store(completionHandler, for: identifier)
    }
}
#endif
