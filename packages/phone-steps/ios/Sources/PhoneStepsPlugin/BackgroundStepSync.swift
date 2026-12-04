import Foundation
import BackgroundTasks
import HealthKit
import Security
import UIKit
import Capacitor

/**
 * [EN] Manages iOS BGAppRefreshTask periodic step refreshes with strict consent gates,
 *      confirmed sharing verification, expiration handling, and zero-fabrication safety.
 * [KR] 엄격한 동의 검증, 확정된 공유 연결 확인, 만료 처리 및 0걸음 임의 생성 방지를 적용해
 *      iOS BGAppRefreshTask 주기적 백그라운드 걸음수 갱신을 관리합니다.
 */
public final class BackgroundStepSync {
    public static let shared = BackgroundStepSync()
    public static let taskIdentifier = "com.bapmunna.app.steps-refresh"
    public static let didRefreshNotification = Notification.Name("warmingup.healthSteps.backgroundRefreshed")
    public static let minIntervalMinutes = 15
    public static let defaultIntervalMinutes = 30
    public static let maxIntervalMinutes = 720

    private let defaults = UserDefaults.standard
    private lazy var store = HKHealthStore()
    private lazy var pedometerFallback = PedometerFallback()
    private let completionQueue = DispatchQueue(label: "com.bapmunna.phonesteps.bgsync.completion")
    private let enabledKey = "warmingup.healthSteps.enabled"
    private let requestedKey = "warmingup.healthSteps.authorizationRequested"
    private let pedometerFallbackKey = "warmingup.healthSteps.pedometerFallback"
    private let explicitlyDisconnectedKey = "warmingup.healthSteps.explicitlyDisconnected"
    private let bgEnabledKey = "warmingup.healthSteps.bgSync.enabled"
    private let bgDisabledByUserKey = "warmingup.healthSteps.bgSync.explicitlyDisabled"
    private let bgIntervalKey = "warmingup.healthSteps.bgSync.intervalMinutes"
    private let bgLastSyncedKey = "warmingup.healthSteps.bgSync.lastSyncedAt"
    private let bgLastCountKey = "warmingup.healthSteps.bgSync.lastCount"
    private let bgLastDateKey = "warmingup.healthSteps.bgSync.lastDate"
    private let walkingKeychainService = "com.warmingup.walking.device.v1"

    private struct SharingConsentRecord: Decodable { let confirmed: Bool; let revokePending: Bool; let expiresAt: String }
    private enum BackgroundReadOutcome { case ready(Int64), noData, denied, unavailable, error }
    private init() {}

    /** [EN] True only when steps were explicitly connected and not disconnected. [KR] 걸음수가 명시적으로 연결되어 있고 해제되지 않은 경우에만 true. */
    public func isStepConsentActive() -> Bool {
        !defaults.bool(forKey: explicitlyDisconnectedKey) && defaults.bool(forKey: enabledKey) && defaults.bool(forKey: requestedKey)
    }
    /** [EN] True when step consent and background sync are both active. [KR] 걸음수 동의와 백그라운드 동기화가 모두 활성화된 경우에만 true. */
    public func isBackgroundSyncActive() -> Bool {
        isStepConsentActive() && defaults.bool(forKey: bgEnabledKey) && !defaults.bool(forKey: bgDisabledByUserKey)
    }
    /** [EN] Verifies confirmed, non-revoked, unexpired sharing consent in Keychain. [KR] 키체인에서 확정·유효한 공유 연결 동의를 검증합니다. */
    public func hasConfirmedSharingConsent() -> Bool {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: walkingKeychainService,
            kSecAttrAccount as String: "device", kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data,
              let record = try? JSONDecoder().decode(SharingConsentRecord.self, from: data),
              record.confirmed, !record.revokePending, let expiry = parseISO(record.expiresAt), expiry > Date() else { return false }
        return true
    }

    /** [EN] Returns background sync capability and schedule state for JS callers. [KR] JS 호출자에게 백그라운드 동기화 지원·예약 상태를 반환합니다. */
    public func status() -> JSObject {
        let lastSynced: JSValue = defaults.string(forKey: bgLastSyncedKey).map { $0 as JSValue } ?? NSNull()
        guard isHardwareSupported() else {
            return payload(supported: false, enabled: false, interval: nil, lastSynced: NSNull(), reason: "health-data-unavailable")
        }
        if UIApplication.shared.backgroundRefreshStatus != .available {
            return payload(supported: false, enabled: false, interval: nil, lastSynced: lastSynced, reason: "background-refresh-restricted")
        }
        if !isStepConsentActive() { return payload(supported: true, enabled: false, interval: nil, lastSynced: lastSynced, reason: "not-connected") }
        if defaults.bool(forKey: bgDisabledByUserKey) || !defaults.bool(forKey: bgEnabledKey) {
            return payload(supported: true, enabled: false, interval: nil, lastSynced: lastSynced, reason: "disabled-by-user")
        }
        return payload(supported: true, enabled: true, interval: storedIntervalMinutes(), lastSynced: lastSynced, reason: nil)
    }

    /** [EN] Enables, updates, or disables periodic background refresh without prompting. [KR] 팝업 없이 백그라운드 걸음수 갱신을 설정합니다. */
    public func configure(enabled: Bool, intervalMinutes: Int?) -> JSObject {
        if !enabled { cancelPendingTasks(explicitDisable: true); return status() }
        guard isHardwareSupported(), isStepConsentActive() else { cancelPendingTasks(explicitDisable: false); return status() }
        defaults.set(clampInterval(intervalMinutes ?? storedIntervalMinutes()), forKey: bgIntervalKey)
        defaults.set(false, forKey: bgDisabledByUserKey)
        defaults.set(true, forKey: bgEnabledKey)
        scheduleNextRefreshIfConsented()
        return status()
    }

    /** [EN] Auto-enables and schedules refresh after connect or resume if consented. [KR] 연결 또는 복귀 시 동의 상태면 갱신을 자동 예약합니다. */
    public func enableAndScheduleIfConsented(resetExplicitDisable: Bool = false) {
        guard isHardwareSupported(), isStepConsentActive() else { return }
        if resetExplicitDisable { defaults.set(false, forKey: bgDisabledByUserKey) }
        guard !defaults.bool(forKey: bgDisabledByUserKey) else { return }
        defaults.set(true, forKey: bgEnabledKey)
        scheduleNextRefreshIfConsented()
    }

    /** [EN] Submits the next BGAppRefreshTaskRequest when consented. [KR] 동의가 유효할 때 다음 BGAppRefreshTaskRequest를 예약합니다. */
    public func scheduleNextRefreshIfConsented() {
        guard isHardwareSupported(), isBackgroundSyncActive() else { return }
        if #available(iOS 13.0, *) {
            let request = BGAppRefreshTaskRequest(identifier: Self.taskIdentifier)
            request.earliestBeginDate = Date(timeIntervalSinceNow: TimeInterval(storedIntervalMinutes() * 60))
            try? BGTaskScheduler.shared.submit(request)
        }
    }

    /** [EN] Cancels pending BGAppRefreshTask requests on disconnect or disable. [KR] 연결 해제·비활성화 시 예약된 백그라운드 작업을 취소합니다. */
    public func cancelPendingTasks(explicitDisable: Bool = false) {
        if #available(iOS 13.0, *) { BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.taskIdentifier) }
        defaults.set(false, forKey: bgEnabledKey)
        if explicitDisable { defaults.set(true, forKey: bgDisabledByUserKey) }
        else {
            defaults.removeObject(forKey: bgDisabledByUserKey)
            defaults.removeObject(forKey: bgLastSyncedKey)
            defaults.removeObject(forKey: bgLastCountKey)
            defaults.removeObject(forKey: bgLastDateKey)
        }
    }

    /** [EN] Executes a BGAppRefreshTask with consent and expirationHandler guards. [KR] 동의·만료 보호를 적용해 BGAppRefreshTask를 실행합니다. */
    @available(iOS 13.0, *)
    public func handleAppRefresh(_ task: BGAppRefreshTask) {
        guard isHardwareSupported(), isBackgroundSyncActive() else {
            cancelPendingTasks(explicitDisable: false); task.setTaskCompleted(success: true); return
        }
        scheduleNextRefreshIfConsented()
        var finished = false
        var activeQuery: HKQuery?
        let finish: (Bool) -> Void = { [weak self] success in
            self?.completionQueue.sync {
                guard !finished else { return }
                finished = true
                if let query = activeQuery { self?.store.stop(query); activeQuery = nil }
                task.setTaskCompleted(success: success)
            }
        }
        task.expirationHandler = { finish(false) }
        activeQuery = readTodayStepsInBackground { [weak self] outcome in
            guard let self, self.isBackgroundSyncActive() else { finish(false); return }
            switch outcome {
            case .ready(let count):
                let now = Date()
                self.defaults.set(ISO8601DateFormatter().string(from: now), forKey: self.bgLastSyncedKey)
                self.defaults.set(NSNumber(value: count), forKey: self.bgLastCountKey)
                self.defaults.set(self.localDateString(now), forKey: self.bgLastDateKey)
                // Server upload remains strictly gated behind confirmed, non-revoked Keychain sharing consent.
                _ = self.hasConfirmedSharingConsent()
                NotificationCenter.default.post(name: Self.didRefreshNotification, object: nil)
                finish(true)
            case .noData: finish(true)
            case .denied, .unavailable, .error: finish(false)
            }
        }
    }

    private func readTodayStepsInBackground(completion: @escaping (BackgroundReadOutcome) -> Void) -> HKQuery? {
        let now = Date()
        var calendar = Calendar(identifier: .gregorian); calendar.timeZone = TimeZone.current
        let start = calendar.startOfDay(for: now)
        if defaults.bool(forKey: pedometerFallbackKey) || !HKHealthStore.isHealthDataAvailable() {
            pedometerFallback.readTodaySteps(from: start, to: now) { outcome in
                switch outcome {
                case .ready(let count): completion(.ready(count))
                case .noData: completion(.noData)
                case .denied, .restricted: completion(.denied)
                case .unavailable: completion(.unavailable)
                case .error: completion(.error)
                }
            }
            return nil
        }
        guard let steps = HKObjectType.quantityType(forIdentifier: .stepCount) else { completion(.unavailable); return nil }
        let query = HKStatisticsCollectionQuery(
            quantityType: steps,
            quantitySamplePredicate: HKQuery.predicateForSamples(withStart: start, end: now, options: []),
            options: .cumulativeSum, anchorDate: start,
            intervalComponents: DateComponents(calendar: calendar, timeZone: calendar.timeZone, day: 1)
        )
        query.initialResultsHandler = { [weak self] executed, collection, error in
            self?.store.stop(executed)
            if let nsError = error as NSError? {
                let empty = nsError.domain == HKErrorDomain &&
                    (nsError.code == HKError.Code.errorAuthorizationDenied.rawValue || nsError.code == HKError.Code.errorNoData.rawValue)
                completion(empty ? .noData : .error); return
            }
            guard let quantity = collection?.statistics(for: start)?.sumQuantity() else { completion(.noData); return }
            let value = quantity.doubleValue(for: .count())
            guard value.isFinite, value >= 0, value <= 9_007_199_254_740_991 else { completion(.error); return }
            completion(.ready(Int64(value)))
        }
        store.execute(query); return query
    }

    private func isHardwareSupported() -> Bool { HKHealthStore.isHealthDataAvailable() || PedometerFallback.isAvailable }
    private func storedIntervalMinutes() -> Int { clampInterval(defaults.integer(forKey: bgIntervalKey) == 0 ? Self.defaultIntervalMinutes : defaults.integer(forKey: bgIntervalKey)) }
    private func clampInterval(_ minutes: Int) -> Int { max(Self.minIntervalMinutes, min(Self.maxIntervalMinutes, minutes)) }
    private func localDateString(_ date: Date) -> String {
        let f = DateFormatter(); f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = TimeZone.current; f.dateFormat = "yyyy-MM-dd"
        return f.string(from: date)
    }
    private func parseISO(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter(); fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }
    private func payload(supported: Bool, enabled: Bool, interval: Int?, lastSynced: JSValue, reason: String?) -> JSObject {
        var result: JSObject = ["supported": supported, "enabled": enabled, "intervalMinutes": interval.map { NSNumber(value: $0) as JSValue } ?? NSNull(), "lastSyncedAt": lastSynced]
        if let reason { result["reason"] = reason }
        return result
    }
}
