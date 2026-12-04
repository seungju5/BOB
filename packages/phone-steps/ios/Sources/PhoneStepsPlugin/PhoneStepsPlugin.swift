import Foundation
import HealthKit
import UIKit
import Capacitor

@objc(PhoneStepsPlugin)
public final class PhoneStepsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PhoneStepsPlugin"
    public let jsName = "PhoneSteps"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readToday", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openWebApp", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openWalkingWebApp", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readRankingToday", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "rankingStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "rankingLink", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "rankingConfirm", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "rankingSync", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "rankingBoard", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "rankingDisconnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "heartsRequest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "walkReminderStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "configureWalkReminders", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "backgroundSyncStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "configureBackgroundSync", returnType: CAPPluginReturnPromise)
    ]

    private lazy var store = HKHealthStore()
    private lazy var pedometerFallback = PedometerFallback()
    private let defaults = UserDefaults.standard
    private let enabledKey = "warmingup.healthSteps.enabled"
    private let requestedKey = "warmingup.healthSteps.authorizationRequested"
    private let pedometerFallbackKey = "warmingup.healthSteps.pedometerFallback"
    private let explicitlyDisconnectedKey = "warmingup.healthSteps.explicitlyDisconnected"
    private var generation: UInt64 = 0
    private var authorizationPending = false
    private var usePedometerFallback = false
    private var queries: [UUID: (HKQuery, CAPPluginCall)] = [:]
    private var healthObserverQuery: HKObserverQuery?
    private var resumeObserver: NSObjectProtocol?
    private var backgroundObserver: NSObjectProtocol?
    @MainActor private lazy var walking = WalkingNative(healthEnabled:{ [weak self] in
        guard let self else { return false }; return self.defaults.bool(forKey:self.enabledKey) && self.defaults.bool(forKey:self.requestedKey)
    },healthRevision:{ [weak self] in self?.generation ?? 0 })
    @MainActor private lazy var walkReminders = WalkReminderCenter()

    private func walkingCall(_ call: CAPPluginCall, operation: @escaping @MainActor () async throws -> JSObject) {
        Task { @MainActor in
            guard self.trusted(call) else { return }
            do { call.resolve(try await operation()) }
            catch let failure as WalkingNativeError { call.reject("연결 상태를 확인해 주세요.",failure.code) }
            catch { call.reject("잠시 후 다시 확인해 주세요.","walking_unavailable") }
        }
    }
    @objc public func readRankingToday(_ call: CAPPluginCall) { walkingCall(call) { try await self.walking.readToday() } }
    @objc public func rankingStatus(_ call: CAPPluginCall) { walkingCall(call) { try self.walking.status() } }
    @objc public func heartsRequest(_ call: CAPPluginCall) { walkingCall(call) {
        let options = call.jsObjectRepresentation
        guard Set(options.keys).isSubset(of:["action", "body"]), options["body"] == nil || call.getObject("body") != nil else { throw WalkingNativeError(code:"invalid_heart_request") }
        return try await self.walking.hearts(action:call.getString("action") ?? "",body:call.getObject("body"))
    } }
    @objc public func rankingLink(_ call: CAPPluginCall) { walkingCall(call) { try await self.walking.link(code:call.getString("code") ?? "") } }
    @objc public func rankingConfirm(_ call: CAPPluginCall) { walkingCall(call) {
        let values = call.jsObjectRepresentation
        return try await self.walking.confirm(consentVersion:call.getString("consentVersion") ?? "",share:WalkingPayload.isBoolean(values["shareTodaySteps"]) && values["shareTodaySteps"] as? Bool == true,shareRanking:values["shareRanking"])
    } }
    @objc public func rankingSync(_ call: CAPPluginCall) { walkingCall(call) { try await self.walking.sync() } }
    @objc public func rankingBoard(_ call: CAPPluginCall) { walkingCall(call) { try await self.walking.board() } }
    @objc public func rankingDisconnect(_ call: CAPPluginCall) { walkingCall(call) { try await self.walking.disconnect(); return [:] } }
    @objc public func walkReminderStatus(_ call: CAPPluginCall) { walkingCall(call) { await self.walkReminders.status() } }
    @objc public func configureWalkReminders(_ call: CAPPluginCall) { walkingCall(call) {
        guard let times = call.getArray("times",String.self) else { throw WalkingNativeError(code:"invalid_reminder_times") }
        return try await self.walkReminders.configure(enabled:call.getBool("enabled") == true,times:times,glucose:call.getBool("bloodSugarReminder") == true)
    } }
    @objc public func openWalkingWebApp(_ call: CAPPluginCall) { walkingCall(call) {
        guard let url = URL(string:"https://warming-up-bapmunna.web.app/walking/") else { throw WalkingNativeError(code:"invalid_request") }
        let opened = await UIApplication.shared.open(url)
        guard opened else { throw WalkingNativeError(code:"browser_unavailable") }; return [:]
    } }

    /** [EN] Returns iOS BGAppRefreshTask periodic step-sync status. [KR] iOS 백그라운드 걸음수 동기화 상태를 반환합니다. */
    @objc public func backgroundSyncStatus(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.trusted(call) else { return }
            call.resolve(BackgroundStepSync.shared.status())
        }
    }

    /** [EN] Enables, updates, or cancels iOS BGAppRefreshTask periodic step sync. [KR] iOS 백그라운드 걸음수 동기화를 설정합니다. */
    @objc public func configureBackgroundSync(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.trusted(call) else { return }
            let enabled = call.getBool("enabled") == true
            let interval = call.getInt("intervalMinutes")
            call.resolve(BackgroundStepSync.shared.configure(enabled: enabled, intervalMinutes: interval))
        }
    }

    public override func load() {
        usePedometerFallback = defaults.bool(forKey: pedometerFallbackKey)
        autoEnableAlwaysOnIfAuthorized()
        startAlwaysOnMonitoringIfActive()
        pushPedometerTodaySnapshotIfActive()
        BackgroundStepSync.shared.enableAndScheduleIfConsented()
        resumeObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
        ) { [weak self] _ in
            guard let self else { return }
            self.autoEnableAlwaysOnIfAuthorized()
            self.startAlwaysOnMonitoringIfActive()
            self.pushPedometerTodaySnapshotIfActive()
            BackgroundStepSync.shared.enableAndScheduleIfConsented()
            // Lifecycle only: no automatic permission prompt.
            self.notifyListeners("appResumed", data: [:])
        }
        backgroundObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
        ) { _ in
            BackgroundStepSync.shared.scheduleNextRefreshIfConsented()
        }
    }

    deinit {
        stopAlwaysOnMonitoring()
        if let resumeObserver { NotificationCenter.default.removeObserver(resumeObserver) }
        if let backgroundObserver { NotificationCenter.default.removeObserver(backgroundObserver) }
    }

    @objc public func status(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.trusted(call) else { return }
            self.autoEnableAlwaysOnIfAuthorized()
            self.startAlwaysOnMonitoringIfActive()
            self.read(call, generation: self.generation)
        }
    }

    @objc public func readToday(_ call: CAPPluginCall) { status(call) }

    @objc public func connect(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.trusted(call), self.available(call) else { return }
            guard !self.authorizationPending else {
                call.reject("A health permission request is already open.", "PERMISSION_REQUEST_PENDING")
                return
            }
            self.generation &+= 1
            self.cancelQueries()
            let requestGeneration = self.generation
            self.defaults.removeObject(forKey: self.explicitlyDisconnectedKey)
            self.defaults.set(true, forKey: self.enabledKey)
            self.usePedometerFallback = false
            self.defaults.removeObject(forKey: self.pedometerFallbackKey)
            guard HKHealthStore.isHealthDataAvailable(),
                  let steps = HKObjectType.quantityType(forIdentifier: .stepCount) else {
                if PedometerFallback.isAvailable {
                    self.activatePedometerFallback(call, generation: requestGeneration)
                } else {
                    call.resolve(self.snapshot("unsupported", reason: "health-data-unavailable"))
                }
                return
            }
            self.authorizationPending = true
            // Empty share types: Bapmunna never writes any HealthKit samples.
            self.store.requestAuthorization(toShare: [], read: [steps]) { completed, error in
                DispatchQueue.main.async {
                    self.authorizationPending = false
                    guard self.current(call, requestGeneration) else { return }
                    guard completed, error == nil else {
                        if self.shouldUsePedometerFallback(for: error) {
                            self.activatePedometerFallback(call, generation: requestGeneration)
                            return
                        }
                        call.resolve(self.failure(error))
                        return
                    }
                    // This is a completed authorization flow, NOT proof of read permission.
                    self.defaults.set(true, forKey: self.requestedKey)
                    self.startAlwaysOnMonitoringIfActive()
                    BackgroundStepSync.shared.enableAndScheduleIfConsented(resetExplicitDisable: true)
                    self.read(call, generation: requestGeneration)
                }
            }
        }
    }

    private func read(_ call: CAPPluginCall, generation requestGeneration: UInt64, retry: Int = 0) {
        guard current(call, requestGeneration) else { return }
        guard defaults.bool(forKey: enabledKey) else { call.resolve(snapshot("not-connected")); return }
        guard available(call) else { return }
        guard defaults.bool(forKey: requestedKey) else { call.resolve(snapshot("permission-required")); return }
        if usePedometerFallback || !HKHealthStore.isHealthDataAvailable() {
            readWithPedometer(call, generation: requestGeneration, retry: retry)
            return
        }
        guard let steps = HKObjectType.quantityType(forIdentifier: .stepCount) else {
            if PedometerFallback.isAvailable {
                readWithPedometer(call, generation: requestGeneration, retry: retry)
            } else {
                call.resolve(snapshot("unsupported", reason: "health-data-unavailable"))
            }
            return
        }
        let end = Date()
        var deviceCalendar = Calendar(identifier: .gregorian)
        deviceCalendar.timeZone = TimeZone.current
        let calendar = deviceCalendar
        let timeZone = calendar.timeZone.identifier
        let start = calendar.startOfDay(for: end)
        let localDate = dateString(end, timeZone: calendar.timeZone)
        // Include overlapping samples and let HealthKit split/merge them into the
        // midnight-anchored day bucket. strictStartDate would drop midnight crossovers.
        let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: [])
        let interval = DateComponents(calendar: calendar, timeZone: calendar.timeZone, day: 1)
        let queryID = UUID()
        let query = HKStatisticsCollectionQuery(quantityType: steps, quantitySamplePredicate: predicate,
            options: .cumulativeSum, anchorDate: start, intervalComponents: interval)
        query.initialResultsHandler = { [weak self] _, collection, error in
            DispatchQueue.main.async {
                guard let self, let completed = self.queries.removeValue(forKey: queryID) else { return }
                // This is a foreground snapshot, not a background observer.
                self.store.stop(completed.0)
                guard self.current(call, requestGeneration) else { return }
                guard timeZone == TimeZone.current.identifier,
                      localDate == self.dateString(Date(), timeZone: TimeZone.current) else {
                    if retry == 0 { self.read(call, generation: requestGeneration, retry: 1) }
                    else { call.resolve(self.snapshot("error", reason: "provider-error")) }
                    return
                }
                if let error = error as NSError? {
                    if self.shouldUsePedometerFallback(for: error, allowPersistedAuthFallback: true) {
                        self.usePedometerFallback = true
                        self.defaults.set(true, forKey: self.pedometerFallbackKey)
                        self.readWithPedometer(call, generation: requestGeneration, retry: retry)
                        return
                    }
                    // HealthKit intentionally hides read-denial. Never claim read permission
                    // from authorizationStatus(for:) (it reports WRITE authorization).
                    if error.domain == HKErrorDomain &&
                        (error.code == HKError.Code.errorAuthorizationDenied.rawValue ||
                         error.code == HKError.Code.errorNoData.rawValue) {
                        call.resolve(self.snapshot("no-data", queried: true, day: localDate, zone: timeZone))
                    } else {
                        call.resolve(self.failure(error))
                    }
                    return
                }
                self.defaults.removeObject(forKey: self.pedometerFallbackKey)
                guard let statistics = collection?.statistics(for: start), let quantity = statistics.sumQuantity() else {
                    // Empty may mean no records, denied access, or records not synced yet.
                    call.resolve(self.snapshot("no-data", queried: true, day: localDate, zone: timeZone))
                    return
                }
                guard statistics.startDate == start,
                      statistics.endDate == calendar.date(byAdding: .day, value: 1, to: start) else {
                    call.resolve(self.snapshot("error", reason: "provider-error")); return
                }
                let value = quantity.doubleValue(for: .count())
                guard value.isFinite, value >= 0, value <= 9_007_199_254_740_991 else {
                    call.resolve(self.snapshot("error", reason: "provider-error")); return
                }
                // HealthKit returns Double statistics; display whole steps as in
                // Apple's daily-step example, including boundary-apportioned samples.
                call.resolve(self.snapshot("ready", count: Int64(value), queried: true, day: localDate, zone: timeZone))
            }
        }
        queries[queryID] = (query, call)
        store.execute(query)
    }

    @objc public func disconnect(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.trusted(call) else { return }
            self.generation &+= 1
            self.usePedometerFallback = false
            self.stopAlwaysOnMonitoring()
            BackgroundStepSync.shared.cancelPendingTasks(explicitDisable: false)
            self.defaults.set(true, forKey: self.explicitlyDisconnectedKey)
            self.defaults.removeObject(forKey: self.enabledKey)
            self.defaults.removeObject(forKey: self.requestedKey)
            self.defaults.removeObject(forKey: self.pedometerFallbackKey)
            self.cancelQueries()
            // Apple's authorization and health store remain under the user's control.
            Task { @MainActor in
                // Offline revoke stays in Keychain as a barrier; no later upload can resume.
                try? await self.walking.disconnect()
                call.resolve(self.snapshot("not-connected"))
            }
        }
    }

    @objc public func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.trusted(call), let url = URL(string: UIApplication.openSettingsURLString) else { return }
            // Public app-settings URL; the web UI also explains Health > Sharing > Apps.
            UIApplication.shared.open(url, options: [:]) { opened in
                if opened { call.resolve() }
                else { call.reject("설정을 열 수 없어요.", "SETTINGS_UNAVAILABLE") }
            }
        }
    }

    @objc public func openWebApp(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.trusted(call),
                  let url = URL(string: "https://warming-up-bapmunna.web.app/") else { return }
            // Fixed URL in the system browser; never forward native tokens or health data.
            UIApplication.shared.open(url, options: [:]) { opened in
                if opened { call.resolve() }
                else { call.reject("웹앱을 열 수 없어요.", "BROWSER_UNAVAILABLE") }
            }
        }
    }

    private func cancelQueries() {
        let pending = Array(queries.values)
        queries.removeAll()
        for (query, call) in pending {
            store.stop(query)
            call.reject("The health steps request was superseded.", "STALE_REQUEST")
        }
    }

    private func current(_ call: CAPPluginCall, _ requestGeneration: UInt64) -> Bool {
        guard generation == requestGeneration else {
            call.reject("The health steps request was superseded.", "STALE_REQUEST")
            return false
        }
        return true
    }

    private func trusted(_ call: CAPPluginCall) -> Bool {
        if let url = bridge?.webView?.url, url.scheme == "capacitor", url.host == "localhost", url.port == nil { return true }
        call.reject("Health steps is available only in the packaged app.", "UNTRUSTED_ORIGIN")
        return false
    }

    private func available(_ call: CAPPluginCall) -> Bool {
        guard HKHealthStore.isHealthDataAvailable() || PedometerFallback.isAvailable else {
            call.resolve(snapshot("unsupported", reason: "health-data-unavailable")); return false
        }
        return true
    }

    /**
     * [EN] Switches this session to CoreMotion CMPedometer fallback after HealthKit fails
     *      due to unavailability or missing HealthKit entitlement.
     * [KR] HealthKit 미지원 또는 엔타이틀먼트 누락으로 실패한 경우 현재 세션을 CoreMotion
     *      CMPedometer 폴백 경로로 전환합니다.
     */
    private func activatePedometerFallback(_ call: CAPPluginCall, generation requestGeneration: UInt64) {
        usePedometerFallback = true
        defaults.set(true, forKey: pedometerFallbackKey)
        defaults.set(true, forKey: requestedKey)
        startAlwaysOnMonitoringIfActive()
        BackgroundStepSync.shared.enableAndScheduleIfConsented(resetExplicitDisable: true)
        readWithPedometer(call, generation: requestGeneration)
    }

    /**
     * [EN] Reads today's hardware step count via CoreMotion CMPedometer using the exact
     *      PhoneStepsSnapshot schema and midnight rollover guard.
     * [KR] CoreMotion CMPedometer로 오늘의 하드웨어 걸음수를 조회하여 동일한
     *      PhoneStepsSnapshot 규격과 자정 경계 검증으로 응답합니다.
     */
    private func readWithPedometer(_ call: CAPPluginCall, generation requestGeneration: UInt64, retry: Int = 0) {
        guard current(call, requestGeneration) else { return }
        let end = Date()
        var deviceCalendar = Calendar(identifier: .gregorian)
        deviceCalendar.timeZone = TimeZone.current
        let timeZone = deviceCalendar.timeZone.identifier
        let start = deviceCalendar.startOfDay(for: end)
        let localDate = dateString(end, timeZone: deviceCalendar.timeZone)
        pedometerFallback.readTodaySteps(from: start, to: end) { [weak self] outcome in
            guard let self else { return }
            guard self.current(call, requestGeneration) else { return }
            guard timeZone == TimeZone.current.identifier,
                  localDate == self.dateString(Date(), timeZone: TimeZone.current) else {
                if retry == 0 { self.readWithPedometer(call, generation: requestGeneration, retry: 1) }
                else { call.resolve(self.snapshot("error", reason: "provider-error")) }
                return
            }
            switch outcome {
            case .ready(let count):
                call.resolve(self.snapshot("ready", count: count, queried: true, day: localDate, zone: timeZone))
            case .noData:
                call.resolve(self.snapshot("no-data", queried: true, day: localDate, zone: timeZone))
            case .denied:
                call.resolve(self.snapshot("permission-denied", day: localDate, zone: timeZone))
            case .restricted:
                call.resolve(self.snapshot("unsupported", reason: "permission-restricted", day: localDate, zone: timeZone))
            case .unavailable:
                call.resolve(self.snapshot("unsupported", reason: "health-data-unavailable", day: localDate, zone: timeZone))
            case .error:
                call.resolve(self.snapshot("error", reason: "provider-error", day: localDate, zone: timeZone))
            }
        }
    }

    /**
     * [EN] Returns true only when CoreMotion pedometer is available and HealthKit failed
     *      due to unavailability or a missing HealthKit entitlement (never on parental restriction).
     * [KR] CoreMotion 만보계가 지원되고 HealthKit이 미지원 또는 엔타이틀먼트 누락으로
     *      실패한 경우에만 true를 반환합니다(기기 제한 오류에는 폴백하지 않음).
     */
    private func shouldUsePedometerFallback(for error: Error?, allowPersistedAuthFallback: Bool = false) -> Bool {
        guard PedometerFallback.isAvailable else { return false }
        guard let nsError = error as NSError? else { return false }
        if nsError.domain == HKErrorDomain && nsError.code == HKError.Code.errorHealthDataRestricted.rawValue {
            return false
        }
        if nsError.domain == HKErrorDomain && nsError.code == HKError.Code.errorHealthDataUnavailable.rawValue {
            return true
        }
        let failureReason = nsError.userInfo[NSLocalizedFailureReasonErrorKey] as? String ?? ""
        let detail = "\(nsError.localizedDescription) \(failureReason)"
        if detail.localizedCaseInsensitiveContains("entitlement") ||
            detail.localizedCaseInsensitiveContains("com.apple.developer.healthkit") {
            return true
        }
        if allowPersistedAuthFallback && defaults.bool(forKey: pedometerFallbackKey) &&
            nsError.domain == HKErrorDomain &&
            (nsError.code == HKError.Code.errorAuthorizationDenied.rawValue ||
             nsError.code == HKError.Code.errorAuthorizationNotDetermined.rawValue) {
            return true
        }
        return false
    }

    private func failure(_ error: Error?) -> JSObject {
        if let value = error as NSError?, value.domain == HKErrorDomain {
            if value.code == HKError.Code.errorHealthDataUnavailable.rawValue {
                return snapshot("unsupported", reason: "health-data-unavailable")
            }
            if value.code == HKError.Code.errorHealthDataRestricted.rawValue {
                return snapshot("unsupported", reason: "permission-restricted")
            }
        }
        return snapshot("error", reason: "provider-error")
    }

    private func dateString(_ date: Date, timeZone: TimeZone) -> String {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: date)
    }

    private func snapshot(_ status: String, count: Int64? = nil, queried: Bool = false, reason: String? = nil, day: String? = nil, zone: String? = nil) -> JSObject {
        let now = Date()
        let serializedCount: JSValue = count.map { NSNumber(value: $0) as JSValue } ?? NSNull()
        let updatedAt: JSValue = queried ? ISO8601DateFormatter().string(from: now) as JSValue : NSNull()
        var result: JSObject = [
            "schemaVersion": 1,
            "status": status,
            "count": serializedCount,
            "localDate": day ?? dateString(now, timeZone: TimeZone.current),
            "timeZone": zone ?? TimeZone.current.identifier,
            "updatedAt": updatedAt,
            "source": "ios-healthkit",
            "partialDay": false,
            "trackingSince": NSNull()
        ]
        if let reason { result["reason"] = reason }
        return result
    }

    /**
     * [EN] Auto-enables always-on reading without a manual button click when CoreMotion
     *      is already OS-authorized or a prior HealthKit/CoreMotion authorization exists
     *      and the user has not explicitly disconnected.
     * [KR] 사용자가 명시적으로 연결을 끄지 않았고 OS 동작 권한이 이미 허용되었거나
     *      기존 HealthKit/CoreMotion 권한 요청 이력이 있으면 별도 시작 버튼 없이
     *      상시 측정 상태를 자동으로 유지·복원합니다.
     */
    private func autoEnableAlwaysOnIfAuthorized() {
        guard !defaults.bool(forKey: explicitlyDisconnectedKey) else { return }
        if defaults.bool(forKey: requestedKey) {
            if !defaults.bool(forKey: enabledKey) {
                defaults.set(true, forKey: enabledKey)
            }
            if !HKHealthStore.isHealthDataAvailable() || defaults.bool(forKey: pedometerFallbackKey) {
                usePedometerFallback = true
            }
            return
        }
        if !defaults.bool(forKey: enabledKey), PedometerFallback.isAvailable, PedometerFallback.isAuthorized {
            defaults.set(true, forKey: enabledKey)
            defaults.set(true, forKey: requestedKey)
            if !HKHealthStore.isHealthDataAvailable() || defaults.bool(forKey: pedometerFallbackKey) {
                usePedometerFallback = true
                defaults.set(true, forKey: pedometerFallbackKey)
            }
        }
    }

    /**
     * [EN] Starts continuous always-on step observation (CoreMotion live updates or HealthKit
     *      HKObserverQuery) and emits `stepsUpdated` whenever today's step count changes.
     * [KR] 상시 실시간 걸음수 감시(CoreMotion 실시간 스트림 또는 HealthKit HKObserverQuery)를
     *      시작하고 오늘 걸음수가 갱신될 때마다 `stepsUpdated` 이벤트를 UI로 전달합니다.
     */
    private func startAlwaysOnMonitoringIfActive() {
        guard !defaults.bool(forKey: explicitlyDisconnectedKey),
              defaults.bool(forKey: enabledKey),
              defaults.bool(forKey: requestedKey) else { return }
        if usePedometerFallback || !HKHealthStore.isHealthDataAvailable() {
            stopHealthObserver()
            pedometerFallback.startLiveTodayUpdates { [weak self] outcome in
                guard let self, self.defaults.bool(forKey: self.enabledKey) else { return }
                let now = Date()
                let zone = TimeZone.current.identifier
                let day = self.dateString(now, timeZone: TimeZone.current)
                switch outcome {
                case .ready(let count):
                    self.notifyListeners("stepsUpdated", data: self.snapshot("ready", count: count, queried: true, day: day, zone: zone))
                case .denied:
                    self.notifyListeners("stepsUpdated", data: self.snapshot("permission-denied", day: day, zone: zone))
                case .noData:
                    self.notifyListeners("stepsUpdated", data: self.snapshot("no-data", queried: true, day: day, zone: zone))
                default:
                    break
                }
            }
            return
        }
        guard let steps = HKObjectType.quantityType(forIdentifier: .stepCount) else { return }
        if healthObserverQuery == nil {
            let observer = HKObserverQuery(sampleType: steps, predicate: nil) { [weak self] _, completionHandler, error in
                defer { completionHandler() }
                guard let self, error == nil else { return }
                DispatchQueue.main.async {
                    self.pushHealthKitTodaySnapshot()
                }
            }
            healthObserverQuery = observer
            store.execute(observer)
            // Request immediate HealthKit background delivery when provisioned; ignores errors on non-background builds.
            store.enableBackgroundDelivery(for: steps, frequency: .immediate) { _, _ in }
        }
        pushHealthKitTodaySnapshot()
    }

    /**
     * [EN] Reads today's HealthKit cumulative sum and emits a live `stepsUpdated` event.
     * [KR] 오늘의 HealthKit 누적 걸음수를 조회해 실시간 `stepsUpdated` 이벤트를 발행합니다.
     */
    private func pushHealthKitTodaySnapshot() {
        guard defaults.bool(forKey: enabledKey),
              defaults.bool(forKey: requestedKey),
              let steps = HKObjectType.quantityType(forIdentifier: .stepCount) else { return }
        let end = Date()
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone.current
        let start = calendar.startOfDay(for: end)
        let zone = calendar.timeZone.identifier
        let day = dateString(end, timeZone: calendar.timeZone)
        let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: [])
        let interval = DateComponents(calendar: calendar, timeZone: calendar.timeZone, day: 1)
        let query = HKStatisticsCollectionQuery(quantityType: steps, quantitySamplePredicate: predicate,
            options: .cumulativeSum, anchorDate: start, intervalComponents: interval)
        query.initialResultsHandler = { [weak self] q, collection, error in
            DispatchQueue.main.async {
                guard let self else { return }
                self.store.stop(q)
                guard error == nil,
                      let stats = collection?.statistics(for: start),
                      let quantity = stats.sumQuantity() else { return }
                let value = quantity.doubleValue(for: .count())
                guard value.isFinite, value >= 0, value <= 9_007_199_254_740_991 else { return }
                self.notifyListeners("stepsUpdated", data: self.snapshot("ready", count: Int64(value), queried: true, day: day, zone: zone))
            }
        }
        store.execute(query)
    }

    /**
     * [EN] Queries today's fresh CoreMotion hardware steps and emits `stepsUpdated`
     *      immediately on launch/resume without fabricating 0 on missing or denied data.
     * [KR] 실행·복귀 시 오늘의 CoreMotion 하드웨어 걸음수를 즉시 조회해
     *      `stepsUpdated` 이벤트를 발행합니다(무기록·거부 시 0걸음 임의 생성 금지).
     */
    private func pushPedometerTodaySnapshotIfActive() {
        guard !defaults.bool(forKey: explicitlyDisconnectedKey),
              defaults.bool(forKey: enabledKey),
              defaults.bool(forKey: requestedKey),
              usePedometerFallback || !HKHealthStore.isHealthDataAvailable(),
              PedometerFallback.isAvailable else { return }
        let end = Date()
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone.current
        let start = calendar.startOfDay(for: end)
        let zone = calendar.timeZone.identifier
        let day = dateString(end, timeZone: calendar.timeZone)
        pedometerFallback.readTodaySteps(from: start, to: end) { [weak self] outcome in
            guard let self,
                  !self.defaults.bool(forKey: self.explicitlyDisconnectedKey),
                  self.defaults.bool(forKey: self.enabledKey) else { return }
            guard zone == TimeZone.current.identifier,
                  day == self.dateString(Date(), timeZone: TimeZone.current) else { return }
            switch outcome {
            case .ready(let count):
                self.notifyListeners("stepsUpdated", data: self.snapshot("ready", count: count, queried: true, day: day, zone: zone))
            case .denied:
                self.notifyListeners("stepsUpdated", data: self.snapshot("permission-denied", day: day, zone: zone))
            case .noData:
                self.notifyListeners("stepsUpdated", data: self.snapshot("no-data", queried: true, day: day, zone: zone))
            case .restricted, .unavailable, .error:
                break
            }
        }
    }

    private func stopHealthObserver() {
        if let observer = healthObserverQuery {
            store.stop(observer)
            healthObserverQuery = nil
        }
        if let steps = HKObjectType.quantityType(forIdentifier: .stepCount) {
            store.disableBackgroundDelivery(for: steps) { _, _ in }
        }
    }

    private func stopAlwaysOnMonitoring() {
        stopHealthObserver()
        pedometerFallback.stopLiveUpdates()
    }
}
