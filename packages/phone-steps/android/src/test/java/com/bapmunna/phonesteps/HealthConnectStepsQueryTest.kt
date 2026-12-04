package com.bapmunna.phonesteps

import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.metadata.DataOrigin
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.time.TimeRangeFilter
import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

/**
 * [EN] Unit tests verifying universal Android Health Connect aggregation (all data origins,
 *      native deduplication via empty `dataOriginFilter`) and strict `no-data` (never synthetic `0`) mapping.
 * [KR] 모든 안드로이드 기기를 지원하는 Health Connect 전체 출처 집계(빈 `dataOriginFilter` 기반 기본 중복 제거)와
 *      기록 없음 시 0걸음을 생성하지 않는 `no-data` 매핑 불변식을 검증하는 단위 테스트입니다.
 */
class HealthConnectStepsQueryTest {

    @Test
    fun buildAggregateRequestUsesEmptyDataOriginFilterForAllAndroidProviders() {
        val window = StepWindow(Instant.parse("2026-12-01T06:30:00Z"), ZoneId.of("Asia/Seoul"))
        val request = HealthConnectStepsQuery.buildAggregateRequest(window)

        val expectedAllOrigins = AggregateRequest(
            metrics = setOf(StepsRecord.COUNT_TOTAL),
            timeRangeFilter = TimeRangeFilter.between(window.start, window.end),
            dataOriginFilter = emptySet()
        )
        val singleOriginFiltered = AggregateRequest(
            metrics = setOf(StepsRecord.COUNT_TOTAL),
            timeRangeFilter = TimeRangeFilter.between(window.start, window.end),
            dataOriginFilter = setOf(DataOrigin("com.example.singleprovider"))
        )

        assertEquals(expectedAllOrigins, request)
        assertNotEquals(singleOriginFiltered, request)
    }

    @Test
    fun mapAggregatedCountNeverFabricatesZeroWhenRecordsAreMissing() {
        val outcome = HealthConnectStepsQuery.mapAggregatedCount(null)

        assertEquals("no-data", outcome.status)
        assertNull(outcome.count)
    }

    @Test
    fun mapAggregatedCountPreservesExplicitZeroAndPositiveCounts() {
        val explicitZero = HealthConnectStepsQuery.mapAggregatedCount(0L)
        val walked = HealthConnectStepsQuery.mapAggregatedCount(6420L)

        assertEquals(StepAggregationOutcome(status = "ready", count = 0L), explicitZero)
        assertEquals(StepAggregationOutcome(status = "ready", count = 6420L), walked)
    }

    @Test
    fun mapAggregatedCountRejectsNegativeAndUnsafeIntegerCounts() {
        assertThrows(IllegalArgumentException::class.java) {
            HealthConnectStepsQuery.mapAggregatedCount(-1L)
        }
        assertThrows(IllegalArgumentException::class.java) {
            HealthConnectStepsQuery.mapAggregatedCount(9_007_199_254_740_992L)
        }
    }

    @Test
    fun readPermissionsAndSourceIdMatchJsContract() {
        assertEquals("android-health-connect", HealthConnectStepsQuery.SOURCE_ID)
        assertEquals(
            setOf(HealthPermission.getReadPermission(StepsRecord::class)),
            HealthConnectStepsQuery.READ_PERMISSIONS
        )
    }
}
