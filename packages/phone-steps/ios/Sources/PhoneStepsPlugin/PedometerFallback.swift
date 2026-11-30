import Foundation
import CoreMotion

/**
 * [EN] Result of reading today's hardware step count via CoreMotion CMPedometer.
 * [KR] CoreMotion CMPedometer로 오늘의 하드웨어 걸음수를 조회한 결과입니다.
 */
enum PedometerFallbackResult {
    case ready(Int64)
    case noData
    case denied
    case restricted
    case unavailable
    case error
}

/**
 * [EN] CoreMotion CMPedometer helper supporting both one-shot queries and always-on live updates
 *      from local midnight. Used when HealthKit is unavailable or lacks entitlements (Personal Team).
 *      Never fabricates synthetic or zero steps on denial, restriction, or missing data.
 * [KR] 오늘 자정 기준 단건 조회와 상시 실시간 걸음수 스트리밍을 모두 지원하는 CoreMotion CMPedometer
 *      헬퍼입니다. HealthKit 미지원·무료 개인 팀 서명 환경에서 동작하며, 권한 거부·제한·무기록 시
 *      임의의 값이나 0걸음을 절대 생성하지 않습니다.
 */
final class PedometerFallback {
    private let pedometer = CMPedometer()
    private var liveUpdatesActive = false
    private var liveDayKey: String?

    /**
     * [EN] Returns whether this iPhone hardware supports CoreMotion step counting.
     * [KR] 현재 iPhone 하드웨어가 CoreMotion 걸음수 측정을 지원하는지 반환합니다.
     */
    static var isAvailable: Bool {
        CMPedometer.isStepCountingAvailable()
    }

    /**
     * [EN] Returns true when CoreMotion motion & fitness permission has already been granted.
     * [KR] CoreMotion 동작 및 피트니스 권한이 이미 허용되어 있는지 반환합니다.
     */
    static var isAuthorized: Bool {
        CMPedometer.authorizationStatus() == .authorized
    }

    /**
     * [EN] Queries today's hardware step count from midnight (`start`) to `now`.
     * [KR] 오늘 자정(`start`)부터 현재 시각(`now`)까지의 하드웨어 걸음수를 조회합니다.
     */
    func readTodaySteps(
        from start: Date? = nil,
        to now: Date = Date(),
        completion: @escaping (PedometerFallbackResult) -> Void
    ) {
        guard Self.isAvailable else {
            DispatchQueue.main.async { completion(.unavailable) }
            return
        }

        switch CMPedometer.authorizationStatus() {
        case .denied:
            DispatchQueue.main.async { completion(.denied) }
            return
        case .restricted:
            DispatchQueue.main.async { completion(.restricted) }
            return
        case .notDetermined, .authorized:
            break
        @unknown default:
            DispatchQueue.main.async { completion(.error) }
            return
        }

        let startDate = start ?? Calendar.current.startOfDay(for: now)
        guard startDate <= now else {
            DispatchQueue.main.async { completion(.error) }
            return
        }

        pedometer.queryPedometerData(from: startDate, to: now) { data, error in
            let outcome = Self.mapResult(data: data, error: error)
            DispatchQueue.main.async {
                completion(outcome)
            }
        }
    }

    /**
     * [EN] Starts always-on live step updates anchored to today's local midnight.
     *      Automatically restarts if the calendar date rolls over past midnight.
     * [KR] 오늘 자정 기준으로 상시 실시간 걸음수 업데이트를 시작합니다.
     *      자정이 지나 날짜가 바뀌면 새 날짜 기준으로 자동 재시작합니다.
     */
    func startLiveTodayUpdates(onUpdate: @escaping (PedometerFallbackResult) -> Void) {
        guard Self.isAvailable else { return }
        let status = CMPedometer.authorizationStatus()
        guard status == .authorized || status == .notDetermined else { return }

        let now = Date()
        let dayKey = Self.dayKey(for: now)
        if liveUpdatesActive && liveDayKey == dayKey { return }

        stopLiveUpdates()
        let startDate = Calendar.current.startOfDay(for: now)
        liveUpdatesActive = true
        liveDayKey = dayKey

        pedometer.startUpdates(from: startDate) { [weak self] data, error in
            let outcome = Self.mapResult(data: data, error: error)
            DispatchQueue.main.async {
                guard let self, self.liveUpdatesActive else { return }
                let currentKey = Self.dayKey(for: Date())
                if currentKey != self.liveDayKey {
                    self.startLiveTodayUpdates(onUpdate: onUpdate)
                    return
                }
                onUpdate(outcome)
            }
        }
    }

    /**
     * [EN] Stops live CoreMotion pedometer updates cleanly.
     * [KR] 실행 중인 CoreMotion 상시 걸음수 업데이트를 안전하게 중지합니다.
     */
    func stopLiveUpdates() {
        if liveUpdatesActive {
            pedometer.stopUpdates()
            liveUpdatesActive = false
            liveDayKey = nil
        }
    }

    deinit {
        stopLiveUpdates()
    }

    private static func dayKey(for date: Date) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone.current
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return "\(parts.year ?? 0)-\(parts.month ?? 0)-\(parts.day ?? 0)-\(TimeZone.current.identifier)"
    }

    /**
     * [EN] Maps CoreMotion callback outputs to a strict result without fabricating steps.
     * [KR] CoreMotion 콜백 결과를 걸음수 임의 생성 없이 엄격한 결과 타입으로 변환합니다.
     */
    private static func mapResult(data: CMPedometerData?, error: Error?) -> PedometerFallbackResult {
        if let nsError = error as NSError? {
            if nsError.domain == CMErrorDomain {
                let code = nsError.code
                if code == Int(CMErrorMotionActivityNotAuthorized.rawValue) ||
                    code == Int(CMErrorNotAuthorized.rawValue) {
                    return .denied
                }
                if code == Int(CMErrorMotionActivityNotAvailable.rawValue) ||
                    code == Int(CMErrorMotionActivityNotEntitled.rawValue) ||
                    code == Int(CMErrorNotAvailable.rawValue) ||
                    code == Int(CMErrorNotEntitled.rawValue) {
                    return .unavailable
                }
                if code == Int(CMErrorNilData.rawValue) {
                    return .noData
                }
            }
            return .error
        }

        switch CMPedometer.authorizationStatus() {
        case .denied: return .denied
        case .restricted: return .restricted
        default: break
        }

        guard let data else { return .noData }
        let value = data.numberOfSteps.doubleValue
        guard value.isFinite, value >= 0, value <= 9_007_199_254_740_991 else {
            return .error
        }
        return .ready(Int64(value))
    }
}
