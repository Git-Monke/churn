import ChurnAPI
import Foundation
import Security

/// The phone's own pairing: Churn's address and this person's device token,
/// as a `Household` of one, in the Keychain. It never leaves this iPhone
/// (`ThisDeviceOnly`), so a backup restored elsewhere has to pair again.
///
/// On the Mac it lives in the data protection keychain, where the app's team
/// signature decides access, so macOS never asks for Keychain access. The
/// older login keychain ties each item to the exact copy of the app that made
/// it, and asks for the login password whenever another copy reads it. So a
/// sign-in an earlier build left there is never read: doing so would put that
/// password prompt in front of the app at launch. The person signs in once
/// more instead. Ad hoc Debug builds can't use the data protection keychain
/// (no team), so they use the login keychain.
struct PhoneKeychain {
    var service = "org.example.churn.phone"
    var account = "default"

    private var base: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    /// Where items go: the data protection keychain on the Mac when this
    /// build may use it; the iPhone and iPad have only that one.
    private func query(dataProtection: Bool) -> [String: Any] {
        var query = base
        #if os(macOS)
        if dataProtection { query[kSecUseDataProtectionKeychain as String] = true }
        #endif
        return query
    }

    func load() -> Household? {
        switch read(query(dataProtection: true)) {
        case let .found(data):
            return decode(data)
        case .missingEntitlement:
            if case let .found(data) = read(query(dataProtection: false)) { return decode(data) }
            return nil
        case .notFound:
            return nil
        }
    }

    func save(_ household: Household) throws {
        let data = try JSONEncoder().encode(household)
        do {
            try write(data, query(dataProtection: true))
        } catch let error as NSError where error.code == Int(errSecMissingEntitlement) {
            try write(data, query(dataProtection: false))
        }
    }

    func delete() {
        if SecItemDelete(query(dataProtection: true) as CFDictionary) == errSecMissingEntitlement {
            SecItemDelete(query(dataProtection: false) as CFDictionary)
        }
    }

    // MARK: Reading and writing

    private enum Lookup { case found(Data), notFound, missingEntitlement }

    private func read(_ query: [String: Any]) -> Lookup {
        var lookup = query
        lookup[kSecReturnData as String] = true
        lookup[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        switch SecItemCopyMatching(lookup as CFDictionary, &result) {
        case errSecSuccess: return (result as? Data).map(Lookup.found) ?? .notFound
        case errSecMissingEntitlement: return .missingEntitlement
        default: return .notFound
        }
    }

    private func write(_ data: Data, _ query: [String: Any]) throws {
        SecItemDelete(query as CFDictionary)
        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(add as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status),
                          userInfo: [NSLocalizedDescriptionKey: "Couldn't save the sign-in in the Keychain (\(status))."])
        }
    }

    private func decode(_ data: Data) -> Household? { try? JSONDecoder().decode(Household.self, from: data) }
}
