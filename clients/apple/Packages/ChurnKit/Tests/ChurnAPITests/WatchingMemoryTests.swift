import ChurnAPI
import Foundation
import Testing

@Suite struct RememberingWhoIsWatching {
    let base = URL(string: "https://churn.example.net")!
    /// Each test gets its own defaults suite, removed afterwards.
    let suiteName = "WatchingMemoryTests-\(UUID().uuidString)"
    var defaults: UserDefaults { UserDefaults(suiteName: suiteName)! }

    func household(choosing id: String? = nil) -> Household {
        var home = Household(baseURL: base, people: [
            PairedPerson(userId: "ann", name: "Ann", token: "a"),
            PairedPerson(userId: "ben", name: "Ben", token: "b"),
        ])
        if let id { home.choose(id) }
        return home
    }

    @Test func aUserOfTheirOwnSkipsThePickerNextTime() {
        defer { UserDefaults().removePersistentDomain(forName: suiteName) }
        let memory = WatchingMemory(defaults: defaults, remembers: true)
        let shared = memory.remember(household(choosing: "ben"))
        #expect(shared.currentId == nil)   // the shared Keychain item holds nobody's choice
        #expect(memory.restore(shared).current?.userId == "ben")
    }

    @Test func aSharedUserIsAskedEachTime() {
        defer { UserDefaults().removePersistentDomain(forName: suiteName) }
        let memory = WatchingMemory(defaults: defaults, remembers: false)
        let shared = memory.remember(household(choosing: "ben"))
        #expect(memory.restore(shared).current == nil)
        #expect(defaults.string(forKey: WatchingMemory.key) == nil)
    }

    @Test func aChoiceSavedInTheHouseholdBeforeIsKept() {
        defer { UserDefaults().removePersistentDomain(forName: suiteName) }
        let memory = WatchingMemory(defaults: defaults, remembers: true)
        #expect(memory.restore(household(choosing: "ann")).current?.userId == "ann")
    }

    @Test func someoneRemovedSinceIsNotChosen() {
        defer { UserDefaults().removePersistentDomain(forName: suiteName) }
        defaults.set("cat", forKey: WatchingMemory.key)
        let memory = WatchingMemory(defaults: defaults, remembers: true)
        #expect(memory.restore(household()).current == nil)
    }

    @Test func theOnlyPersonNeedsNoSavedChoice() {
        defer { UserDefaults().removePersistentDomain(forName: suiteName) }
        let memory = WatchingMemory(defaults: defaults, remembers: true)
        let one = Household(baseURL: base, people: [PairedPerson(userId: "ann", name: "Ann", token: "a")])
        #expect(memory.restore(memory.remember(one)).current?.userId == "ann")
        #expect(defaults.string(forKey: WatchingMemory.key) == nil)
    }
}
