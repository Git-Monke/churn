import ChurnAPI
import Foundation
import Security
import TVServices

/// How a pairing was saved before the app kept one per person.
private struct LegacyCredential: Codable {
    let baseURL: URL
    let token: String
}

/// Everyone paired on this Apple TV, with their device tokens.
///
/// The app runs as the current Apple TV user (the user-management entitlement),
/// so its preferences are that user's. The household itself goes in the
/// user-independent Keychain, so it pairs once for every user of the TV; who is
/// watching is kept per user by `WatchingMemory`.
struct CredentialStore {
    var service = "org.example.churn.device"
    var account = "default"

    private var memory: WatchingMemory {
        WatchingMemory(defaults: .standard, remembers: TVUserManager().shouldStorePreferencesForCurrentUser)
    }

    private func query(shared: Bool) -> [String: Any] {
        var query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                    kSecAttrService as String: service,
                                    kSecAttrAccount as String: account]
        if shared { query[kSecUseUserIndependentKeychain as String] = true }
        return query
    }

    private func read(shared: Bool) -> Data? {
        var lookup = query(shared: shared)
        lookup[kSecReturnData as String] = true
        lookup[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(lookup as CFDictionary, &result) == errSecSuccess else { return nil }
        return result as? Data
    }

    func load() -> Household? {
        let sharedData = read(shared: true)
        // Without the shared item, it was saved before the household moved to
        // the user-independent Keychain.
        guard let data = sharedData ?? read(shared: false) else { return nil }
        let household: Household
        if let decoded = try? JSONDecoder().decode(Household.self, from: data) {
            household = decoded
        } else if let old = try? JSONDecoder().decode(LegacyCredential.self, from: data) {
            // Named from the session at the next launch (Household.identify).
            household = Household(baseURL: old.baseURL, people: [PairedPerson(userId: "", name: "", token: old.token)])
        } else {
            return nil
        }
        let restored = memory.restore(household)
        // Rewrite it where it now belongs, without anyone's choice in it.
        if sharedData == nil || household.currentId != nil { try? save(restored) }
        return restored
    }

    func save(_ household: Household) throws {
        let data = try JSONEncoder().encode(memory.remember(household))
        SecItemDelete(query(shared: false) as CFDictionary)
        SecItemDelete(query(shared: true) as CFDictionary)
        func add(shared: Bool) -> OSStatus {
            var add = query(shared: shared)
            add[kSecValueData as String] = data
            // ThisDeviceOnly: the pairing tokens never travel in a backup to another device.
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            return SecItemAdd(add as CFDictionary, nil)
        }
        var status = add(shared: true)
        // Without the shared Keychain (a build missing the entitlement), keep
        // the pairing in this user's own rather than losing it.
        if status != errSecSuccess { status = add(shared: false) }
        guard status == errSecSuccess else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status),
                          userInfo: [NSLocalizedDescriptionKey: "Couldn't save the pairing in the Keychain (\(status))."])
        }
    }

    func delete() {
        SecItemDelete(query(shared: false) as CFDictionary)
        SecItemDelete(query(shared: true) as CFDictionary)
        memory.forget()
    }
}
