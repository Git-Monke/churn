import ChurnAPI
import Foundation
import Testing
@testable import Churn

/// The demo's pairing is kept in memory, never in the Keychain.
@Suite struct InMemoryPairingStoreTests {
    @Test func itKeepsWhatIsSavedUntilDeleted() throws {
        let store = InMemoryPairingStore()
        #expect(store.load() == nil)
        let home = Household(baseURL: StubChurn.baseURL, people: [PairedPerson(userId: "sam", name: "Sam", token: "t")])
        try store.save(home)
        #expect(store.load() == home)
        store.delete()
        #expect(store.load() == nil)
    }

    @Test func eachStoreIsItsOwn() throws {
        let one = InMemoryPairingStore()
        try one.save(Household(baseURL: StubChurn.baseURL))
        #expect(InMemoryPairingStore().load() == nil)
    }
}
