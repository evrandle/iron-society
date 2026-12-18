import Foundation
import Combine
@preconcurrency import HealthKit
import Security
import WidgetKit

private struct Credential: Codable {
    let origin: URL
    let token: String
}
private enum BridgeError: Error { case invalidServer, unavailable, noPairing, rejected, revoked, keychain }
private enum Keychain {
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "IronSociety.health-pairing",
        kSecAttrAccount as String: "paired-companion"
    ]

    static func load() -> Credential? {
        var item: CFTypeRef?
        let search = query.merging([kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]) { a, _ in a }
        guard SecItemCopyMatching(search as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(Credential.self, from: data)
    }

    static func save(_ credential: Credential) throws {
        let data = try JSONEncoder().encode(credential)
        let status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound else { throw BridgeError.keychain }
        var insert = query
        insert[kSecValueData as String] = data
        insert[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        guard SecItemAdd(insert as CFDictionary, nil) == errSecSuccess else { throw BridgeError.keychain }
    }

    static func clear() { _ = SecItemDelete(query as CFDictionary) }
}
private final class RejectRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
private struct ImportWorkout: Encodable {
    let id: UUID
    let sport: String
    let start: String
    let seconds: Int
    let meters: Double
}
private struct Batch: Encodable {
    let workouts: [ImportWorkout]
    let deleted: [UUID]
    let scope = "workouts"
}

@MainActor
final class HealthBridge: ObservableObject {
    @Published private(set) var status = "No workout data has been sent in this session."
    @Published private(set) var busy = false
    @Published private(set) var paired = Keychain.load() != nil
    private let health = HKHealthStore()
    private let transport = URLSession(configuration: .ephemeral, delegate: RejectRedirects(), delegateQueue: nil)
    private let anchorKey = "iron-health-anchor"

    private func post<Body: Encodable>(_ path: String, origin: URL, body: Body, token: String? = nil) async throws -> Data {
        var request = URLRequest(url: origin.appending(path: path))
        request.httpMethod = "POST"
        request.timeoutInterval = 15
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        request.httpBody = try JSONEncoder().encode(body)
        let (data, response) = try await transport.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw BridgeError.rejected }
        if http.statusCode == 401 { throw BridgeError.revoked }
        guard (200..<300).contains(http.statusCode) else { throw BridgeError.rejected }
        return data
    }

    func pair(server: String, code: String) async {
        busy = true
        defer { busy = false }
        do {
            let input = server.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let origin = URL(string: input), origin.scheme == "https", origin.host != nil,
                  origin.user == nil, origin.password == nil, origin.query == nil, origin.fragment == nil,
                  origin.path.isEmpty || origin.path == "/" else { throw BridgeError.invalidServer }
            struct PairingRequest: Encodable { let code: String }
            struct PairingReply: Decodable { let token: String }
            let data = try await post("api/health-pair", origin: origin, body: PairingRequest(code: code.trimmingCharacters(in: .whitespacesAndNewlines)))
            let value = try JSONDecoder().decode(PairingReply.self, from: data)
            try Keychain.save(Credential(origin: origin, token: value.token))
            UserDefaults.standard.removeObject(forKey: anchorKey)
            paired = true
            status = "Paired. Choose whether to grant workout access before syncing."
        } catch {
            status = "Pairing failed. Check the HTTPS address and create a fresh code."
        }
    }

    func unpair() {
        Keychain.clear()
        UserDefaults.standard.removeObject(forKey: anchorKey)
        WidgetPreferences.enabled = false
        WidgetCenter.shared.reloadAllTimelines()
        paired = false
        status = "Unpaired on this phone. Use Connections on the web to revoke server access or delete imports."
    }

    func requestReadPermission() async {
        busy = true
        defer { busy = false }
        guard HKHealthStore.isHealthDataAvailable() else {
            status = "Apple Health is unavailable on this device."
            return
        }
        do {
            try await health.requestAuthorization(toShare: [], read: [HKObjectType.workoutType()])
            status = "Permission request finished. Apple does not disclose whether read access was denied."
        } catch {
            status = "Workout permission could not be requested."
        }
    }

    private func read(_ anchor: HKQueryAnchor?) async throws -> ([HKWorkout], [UUID], HKQueryAnchor?) {
        try await withCheckedThrowingContinuation { continuation in
            let query = HKAnchoredObjectQuery(type: HKObjectType.workoutType(), predicate: nil, anchor: anchor, limit: 100) {
                _, samples, deletions, next, error in
                if let error { continuation.resume(throwing: error); return }
                continuation.resume(returning: (samples?.compactMap { $0 as? HKWorkout } ?? [], deletions?.map(\.uuid) ?? [], next))
            }
            health.execute(query)
        }
    }

    private func summary(_ workout: HKWorkout) -> ImportWorkout? {
        let sport: String
        switch workout.workoutActivityType {
        case .running: sport = "Run"
        case .walking: sport = "Walk"
        case .hiking: sport = "Hike"
        case .cycling: sport = "Bike"
        case .downhillSkiing, .crossCountrySkiing: sport = "Ski"
        case .rowing: sport = "Row"
        case .swimming: sport = "Swim"
        default: return nil
        }
        let seconds = workout.duration.rounded()
        let meters = workout.totalDistance?.doubleValue(for: .meter()) ?? 0
        guard seconds.isFinite, seconds > 0, seconds <= 86_400, meters.isFinite, meters >= 0, meters <= 1_000_000 else { return nil }
        return ImportWorkout(id: workout.uuid, sport: sport, start: ISO8601DateFormatter().string(from: workout.startDate),
                             seconds: Int(seconds), meters: meters)
    }

    func sync() async {
        busy = true
        defer { busy = false }
        do {
            guard HKHealthStore.isHealthDataAvailable() else { throw BridgeError.unavailable }
            guard let credential = Keychain.load() else { throw BridgeError.noPairing }
            var anchor = UserDefaults.standard.data(forKey: anchorKey).flatMap {
                try? NSKeyedUnarchiver.unarchivedObject(ofClass: HKQueryAnchor.self, from: $0)
            }
            var count = 0
            for _ in 0..<10 {
                let (rows, deleted, next) = try await read(anchor)
                let summaries = rows.compactMap(summary)
                if !summaries.isEmpty || !deleted.isEmpty {
                    _ = try await post("api/health-sync", origin: credential.origin,
                                       body: Batch(workouts: summaries, deleted: deleted), token: credential.token)
                }
                count += summaries.count
                if let next {
                    let archive = try NSKeyedArchiver.archivedData(withRootObject: next, requiringSecureCoding: true)
                    UserDefaults.standard.set(archive, forKey: anchorKey)
                    anchor = next
                }
                if rows.count + deleted.count < 100 {
                    status = count == 0 ? "No accessible new workouts. Check read permission in Apple Health if needed." : "Synced \(count) private workout summaries."
                    return
                }
            }
            status = "Synced \(count) summaries. Tap sync again to continue."
        } catch BridgeError.revoked {
            unpair()
            status = "This pairing was revoked. Create a new code to reconnect."
        } catch {
            status = "Sync did not finish. No failed batch was marked complete. Check your connection and permissions."
        }
    }
}
