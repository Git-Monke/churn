@testable import ChurnAPI
import Foundation
import Testing

@Suite struct ServerMemoryTests {
    private func device() -> UserDefaults { UserDefaults(suiteName: "server-\(UUID().uuidString)")! }

    @Test func aNewDeviceFindsTheAddressAnotherUsed() {
        let cloud = InMemoryCloudValues()
        ServerMemory(defaults: device(), cloud: cloud).remember("https://churn.example.ts.net")
        #expect(ServerMemory(defaults: device(), cloud: cloud).saved == "https://churn.example.ts.net")
    }

    @Test func aDeviceKeepsItsOwnAddress() {
        let cloud = InMemoryCloudValues()
        let here = device()
        ServerMemory(defaults: here, cloud: cloud).remember("http://192.168.1.5:4000")
        ServerMemory(defaults: device(), cloud: cloud).remember("https://churn.example.ts.net")
        #expect(ServerMemory(defaults: here, cloud: cloud).saved == "http://192.168.1.5:4000")
    }

    @Test func withoutICloudItIsThisDevicesAlone() {
        let here = device()
        #expect(ServerMemory(defaults: here, cloud: nil).saved == nil)
        ServerMemory(defaults: here, cloud: nil).remember("https://churn.example.ts.net")
        #expect(ServerMemory(defaults: here, cloud: nil).saved == "https://churn.example.ts.net")
    }
}
