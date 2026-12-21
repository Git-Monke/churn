import Foundation

/// What the iPhone tells Churn so that Churn can update the On Its Way Live
/// Activity through Apple's push service while the app isn't running.
///
/// Churn keeps one registration per device sign-in, replacing it when the
/// token changes, and sends `liveactivity` pushes to it whose `content-state`
/// is an `OnItsWaySummary`. ActivityKit decodes that with a plain
/// `JSONDecoder`, so dates in it are seconds since 1 January 2001 (Apple's
/// reference date), not Unix time.
public struct LiveActivityRegistration: Codable, Sendable, Equatable {
    /// Which of Apple's push servers the token belongs to: development for
    /// builds run from Xcode, production for TestFlight and the App Store.
    public enum Environment: String, Codable, Sendable {
        case development, production
    }

    /// The activity's push token, as lowercase hex.
    public let token: String
    public let environment: Environment
    /// The app's bundle identifier; Apple's push topic is this plus
    /// ".push-type.liveactivity".
    public let bundleId: String

    public init(token: Data, environment: Environment, bundleId: String) {
        self.token = token.map { String(format: "%02x", $0) }.joined()
        self.environment = environment
        self.bundleId = bundleId
    }
}

extension ChurnClient {
    /// Hands Churn the Live Activity's push token.
    /// - Returns: false when this Churn can't send pushes (an older server),
    ///   so the app stops asking until it is signed in again.
    @discardableResult
    public func registerLiveActivity(_ registration: LiveActivityRegistration) async throws -> Bool {
        let req = try request(url("live-activity"), method: "POST", body: registration)
        let (data, response) = try await transport.send(req)
        if response.statusCode == 404 || response.statusCode == 501 { return false }
        try Self.check(response, data)
        return true
    }

    /// Tells Churn to stop updating this device's Live Activity (it ended,
    /// or the app signed out).
    public func unregisterLiveActivity() async throws {
        let req = try request(url("live-activity"), method: "DELETE")
        let (data, response) = try await transport.send(req)
        guard response.statusCode != 404 else { return }
        try Self.check(response, data)
    }
}

/// A device's push token for alerts, such as "Sign in Living Room TV?" when
/// a TV starts signing in. Churn wants the same fields as for the Live
/// Activity; this token is the app's own, not the activity's.
public typealias PushRegistration = LiveActivityRegistration

extension ChurnClient {
    /// Asks Churn to alert this iPhone when a TV starts signing in.
    /// - Returns: false when this Churn can't send them (an older server, or
    ///   no push key set up).
    @discardableResult
    public func registerSignInAlerts(_ registration: PushRegistration) async throws -> Bool {
        let req = try request(url("sign-in-alerts"), method: "POST", body: registration)
        let (data, response) = try await transport.send(req)
        if response.statusCode == 404 || response.statusCode == 501 { return false }
        try Self.check(response, data)
        return true
    }

    /// Stops those alerts (signing out).
    public func unregisterSignInAlerts() async throws {
        let req = try request(url("sign-in-alerts"), method: "DELETE")
        let (data, response) = try await transport.send(req)
        guard response.statusCode != 404 else { return }
        try Self.check(response, data)
    }
}
