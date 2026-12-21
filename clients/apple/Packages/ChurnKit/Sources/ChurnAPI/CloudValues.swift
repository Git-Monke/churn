import Foundation

/// Small values shared between a person's devices through iCloud's key-value
/// store (`NSUbiquitousKeyValueStore`): the server address and the captions
/// choice. Never a sign-in: each device pairs with Churn on its own.
public protocol CloudValues: AnyObject {
    func string(forKey key: String) -> String?
    func data(forKey key: String) -> Data?
    func set(_ value: Any?, forKey key: String)
}

extension NSUbiquitousKeyValueStore: CloudValues {}

/// A test's own iCloud, in memory.
public final class InMemoryCloudValues: CloudValues {
    private var values: [String: Any] = [:]
    public init() {}
    public func string(forKey key: String) -> String? { values[key] as? String }
    public func data(forKey key: String) -> Data? { values[key] as? Data }
    public func set(_ value: Any?, forKey key: String) { values[key] = value }
}

/// The Churn address this device found or was given, kept on the device and
/// in iCloud, so a person's next device finds Churn without typing it.
public struct ServerMemory {
    public static let key = "serverAddress"
    let defaults: UserDefaults
    let cloud: (any CloudValues)?

    public init(defaults: UserDefaults, cloud: (any CloudValues)?) {
        self.defaults = defaults
        self.cloud = cloud
    }

    /// This device's own, else one another of the person's devices used.
    public var saved: String? {
        let address = defaults.string(forKey: Self.key) ?? cloud?.string(forKey: Self.key)
        return address?.isEmpty == false ? address : nil
    }

    public func remember(_ address: String) {
        defaults.set(address, forKey: Self.key)
        cloud?.set(address, forKey: Self.key)
    }
}
