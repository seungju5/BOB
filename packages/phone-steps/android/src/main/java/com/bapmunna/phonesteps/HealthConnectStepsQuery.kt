package com.bapmunna.phonesteps

import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.time.TimeRangeFilter

/**
 * [EN] Normalized outcome of a Health Connect step total aggregation.
 *      `status` is `"no-data"` with `count = null` when no records exist; never fabricates `0`.
 * [KR] Health Connect 걸음수 집계 결과를 정규화한 모델입니다.
 *      기록이 없으면 `status = "no-data"`, `count = null`을 유지하며 `0`걸음을 임의 생성하지 않습니다.
 */
internal data class StepAggregationOutcome(
    val status: String,
    val count: Long?
)

/**
 * [EN] Shared Android Health Connect query builder and result mapper for all Android devices.
 *      Uses an empty `dataOriginFilter` so Health Connect's native priority/deduplication engine
 *      aggregates across all connected step providers without double-counting overlapping intervals.
 * [KR] 모든 안드로이드 기기를 지원하는 공용 Health Connect 조회 빌더 및 결과 매퍼입니다.
 *      빈 `dataOriginFilter`를 사용해 연결된 모든 걸음수 출처를 Health Connect 기본 우선순위·중복 제거 엔진으로 합산합니다.
 */
internal object HealthConnectStepsQuery {
    const val SOURCE_ID: String = "android-health-connect"

    /**
     * [EN] Read-only Health Connect permission set (READ_STEPS only; no write, location, or workout access).
     * [KR] 읽기 전용 Health Connect 권한 집합입니다(READ_STEPS만 요청하며 쓰기·위치·운동 권한은 요청하지 않음).
     */
    val READ_PERMISSIONS: Set<String> = setOf(
        HealthPermission.getReadPermission(StepsRecord::class)
    )

    /**
     * [EN] Optional Health Connect background read permission enabling WorkManager step sync while closed or locked.
     * [KR] 앱이 닫혀 있거나 화면이 잠긴 상태에서도 WorkManager 걸음수 동기화를 허용하는 Health Connect 백그라운드 읽기 권한입니다.
     */
    val BACKGROUND_READ_PERMISSION: String = HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND

    /**
     * [EN] Returns the Health Connect permission set to request during initial connect:
     *      includes `BACKGROUND_READ_PERMISSION` alongside `READ_PERMISSIONS` when the device's
     *      Health Connect provider advertises background-read support, and falls back safely to
     *      `READ_PERMISSIONS` on older Android devices or if feature inspection fails.
     * [KR] 최초 연결 시 요청할 Health Connect 권한 집합을 반환합니다.
     *      기기의 Health Connect 제공자가 백그라운드 읽기 기능을 지원하면 `READ_PERMISSIONS`와
     *      `BACKGROUND_READ_PERMISSION`을 함께 요청하고, 미지원 기기나 조회 예외 시 `READ_PERMISSIONS`만 안전하게 반환합니다.
     */
    fun requestPermissionsFor(client: HealthConnectClient): Set<String> {
        val supportsBackgroundRead = try {
            client.features.getFeatureStatus(HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_IN_BACKGROUND) ==
                HealthConnectFeatures.FEATURE_STATUS_AVAILABLE
        } catch (_: Exception) {
            false
        }
        return if (supportsBackgroundRead) READ_PERMISSIONS + BACKGROUND_READ_PERMISSION else READ_PERMISSIONS
    }

    /**
     * [EN] Builds a deduplicated `StepsRecord.COUNT_TOTAL` aggregate request across all installed
     *      Health Connect data origins within the given `[window.start, window.end]` interval.
     * [KR] 지정된 `[window.start, window.end]` 구간에서 기기에 연결된 모든 Health Connect 데이터 출처의
     *      중복 제거 걸음수 합계(`StepsRecord.COUNT_TOTAL`) 요청을 생성합니다.
     */
    fun buildAggregateRequest(window: StepWindow): AggregateRequest = AggregateRequest(
        metrics = setOf(StepsRecord.COUNT_TOTAL),
        timeRangeFilter = TimeRangeFilter.between(window.start, window.end),
        dataOriginFilter = emptySet()
    )

    /**
     * [EN] Validates a Health Connect aggregate count and maps absence (`null`) to `"no-data"`
     *      while preserving valid nonnegative totals (including explicit provider `0L`) as `"ready"`.
     * [KR] Health Connect 집계 걸음수를 검증해 기록 없음(`null`)은 `"no-data"`로,
     *      유효한 0 이상 정수(제공자가 명시적으로 반환한 `0L` 포함)는 `"ready"`로 매핑합니다.
     */
    fun mapAggregatedCount(rawCount: Long?): StepAggregationOutcome {
        val validated = StepWindow.validateCount(rawCount)
        return if (validated == null) {
            StepAggregationOutcome(status = "no-data", count = null)
        } else {
            StepAggregationOutcome(status = "ready", count = validated)
        }
    }
}
