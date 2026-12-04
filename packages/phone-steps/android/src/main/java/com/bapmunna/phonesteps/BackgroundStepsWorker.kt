package com.bapmunna.phonesteps

import android.content.Context
import android.content.SharedPreferences
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.records.StepsRecord
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.getcapacitor.JSObject
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import org.json.JSONObject

/**
 * [EN] Periodic Android WorkManager worker that refreshes today's Health Connect steps
 *      only after explicit user consent. Never fabricates 0 steps or logs PII.
 * [KR] 사용자의 명시적 동의 이후에만 Health Connect 오늘 걸음수를 주기적으로 갱신하는
 *      WorkManager 워커입니다. 0걸음을 임의 생성하거나 개인정보를 로깅하지 않습니다.
 */
class BackgroundStepsWorker(
    appContext: Context,
    workerParams: WorkerParameters
) : CoroutineWorker(appContext, workerParams) {

    override suspend fun doWork(): Result {
        if (!BackgroundStepsScheduler.isBackgroundSyncConsented(applicationContext)) {
            BackgroundStepsScheduler.cancel(applicationContext, explicitDisable = false)
            return Result.success()
        }
        if (HealthConnectClient.getSdkStatus(applicationContext) != HealthConnectClient.SDK_AVAILABLE) return Result.success()
        return try {
            val client = HealthConnectClient.getOrCreate(applicationContext)
            if (!client.permissionController.getGrantedPermissions().containsAll(HealthConnectStepsQuery.READ_PERMISSIONS)) return Result.success()
            val window = StepWindow(Instant.now(), ZoneId.systemDefault())
            if (!window.start.isBefore(window.end)) return Result.success()
            val aggregate = client.aggregate(HealthConnectStepsQuery.buildAggregateRequest(window))
            if (!BackgroundStepsScheduler.isBackgroundSyncConsented(applicationContext)) return Result.success()
            if (!client.permissionController.getGrantedPermissions().containsAll(HealthConnectStepsQuery.READ_PERMISSIONS)) return Result.success()
            if (!window.isCurrent(Instant.now(), ZoneId.systemDefault())) return Result.success()
            val count = HealthConnectStepsQuery.mapAggregatedCount(aggregate[StepsRecord.COUNT_TOTAL]).count ?: return Result.success()
            BackgroundStepsScheduler.recordSyncedSnapshot(
                context = applicationContext,
                isoTimestamp = Instant.now().toString(),
                localDate = window.date.toString(),
                count = count
            )
            syncConfirmedSharingIfReady(client, count)
            Result.success()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: SecurityException) {
            // Background read may require extra OS permission; fail closed without fabricating 0.
            Result.success()
        } catch (_: Exception) {
            Result.retry()
        }
    }

    /**
     * [EN] Uploads KST today steps only when a confirmed, non-revoked sharing link exists.
     * [KR] 확정되고 취소 대기 중이 아닌 공유 연결이 있을 때만 KST 기준 오늘 걸음수를 업로드합니다.
     */
    private suspend fun syncConfirmedSharingIfReady(client: HealthConnectClient, localCount: Long) {
        if (localCount < 0L) return
        try {
            val walking = WalkingClient(applicationContext)
            if (!walking.isReady()) return
            val kstWindow = StepWindow(Instant.now(), ZoneId.of("Asia/Seoul"))
            if (!kstWindow.start.isBefore(kstWindow.end)) return
            val kstAggregate = client.aggregate(HealthConnectStepsQuery.buildAggregateRequest(kstWindow))
            val kstCount = HealthConnectStepsQuery.mapAggregatedCount(kstAggregate[StepsRecord.COUNT_TOTAL]).count ?: return
            val snapshot = JSObject().put("status", "ready").put("count", kstCount)
                .put("localDate", kstWindow.date.toString()).put("timeZone", "Asia/Seoul").put("queriedAt", kstWindow.end.toString())
            walking.sync(
                snapshot = snapshot,
                expected = walking.revision,
                healthPermitted = {
                    HealthConnectClient.getSdkStatus(applicationContext) == HealthConnectClient.SDK_AVAILABLE &&
                        client.permissionController.getGrantedPermissions().containsAll(HealthConnectStepsQuery.READ_PERMISSIONS)
                },
                stillCurrent = { BackgroundStepsScheduler.isBackgroundSyncConsented(applicationContext) }
            )
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            // Never surface setup/network errors or log PII/step counts in background worker.
        }
    }
}

/**
 * [EN] Schedules, inspects, and cancels unique periodic Android WorkManager step-sync work
 *      enforcing a >= 15 minute interval and explicit consent gates.
 * [KR] 최소 15분 주기 제한과 명시적 동의 검증을 적용해 Android WorkManager 주기적
 *      걸음수 동기화 작업을 예약·조회·취소합니다.
 */
internal object BackgroundStepsScheduler {
    const val UNIQUE_WORK_NAME = "com.bapmunna.app.steps_periodic_sync"
    const val MIN_INTERVAL_MINUTES = 15L
    const val DEFAULT_INTERVAL_MINUTES = 30L
    const val MAX_INTERVAL_MINUTES = 720L

    private const val PREFS_NAME = "warming_up_health_steps"
    private const val ENABLED_KEY = "enabled"
    private const val EXPLICITLY_DISCONNECTED_KEY = "explicitly_disconnected"
    private const val BG_ENABLED_KEY = "bg_sync_enabled"
    private const val BG_DISABLED_BY_USER_KEY = "bg_sync_explicitly_disabled"
    private const val BG_INTERVAL_KEY = "bg_sync_interval_minutes"
    private const val BG_LAST_SYNCED_KEY = "bg_sync_last_synced_at"
    private const val BG_LAST_SYNCED_DATE_KEY = "bg_sync_last_local_date"
    private const val BG_LAST_SYNCED_COUNT_KEY = "bg_sync_last_count"

    private fun prefs(context: Context): SharedPreferences = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    fun isStepConsentActive(context: Context): Boolean = prefs(context).getBoolean(ENABLED_KEY, false) && !prefs(context).getBoolean(EXPLICITLY_DISCONNECTED_KEY, false)
    fun isBackgroundSyncConsented(context: Context): Boolean = isStepConsentActive(context) && prefs(context).getBoolean(BG_ENABLED_KEY, false) && !prefs(context).getBoolean(BG_DISABLED_BY_USER_KEY, false)
    fun clampInterval(minutes: Long): Long = minutes.coerceIn(MIN_INTERVAL_MINUTES, MAX_INTERVAL_MINUTES)
    fun currentIntervalMinutes(context: Context): Long = clampInterval(prefs(context).getLong(BG_INTERVAL_KEY, DEFAULT_INTERVAL_MINUTES))
    fun recordSyncedAt(context: Context, isoTimestamp: String) { prefs(context).edit().putString(BG_LAST_SYNCED_KEY, isoTimestamp).apply() }

    /**
     * [EN] Persists the timestamp and verified `(localDate, count)` from a real Health Connect
     *      background read; ignores negative counts and never fabricates `0`.
     * [KR] 실제 Health Connect 백그라운드 조회에서 검증된 시각과 `(localDate, count)`를 저장하며,
     *      음수 값은 무시하고 `0`걸음을 임의 생성하지 않습니다.
     */
    fun recordSyncedSnapshot(context: Context, isoTimestamp: String, localDate: String, count: Long) {
        if (count < 0L || localDate.isBlank()) return
        prefs(context).edit()
            .putString(BG_LAST_SYNCED_KEY, isoTimestamp)
            .putString(BG_LAST_SYNCED_DATE_KEY, localDate)
            .putLong(BG_LAST_SYNCED_COUNT_KEY, count)
            .apply()
    }

    /**
     * [EN] Returns the last background-verified `(localDate, count)` pair if present and nonnegative.
     * [KR] 저장된 마지막 백그라운드 검증 `(localDate, count)` 쌍이 유효한 0 이상 값이면 반환합니다.
     */
    fun lastSyncedSnapshot(context: Context): Pair<String, Long>? {
        val store = prefs(context)
        val localDate = store.getString(BG_LAST_SYNCED_DATE_KEY, null)?.takeIf { it.isNotBlank() } ?: return null
        if (!store.contains(BG_LAST_SYNCED_COUNT_KEY)) return null
        val count = store.getLong(BG_LAST_SYNCED_COUNT_KEY, -1L)
        return if (count >= 0L) Pair(localDate, count) else null
    }

    /** [EN] Enqueues PeriodicWorkRequest (>= 15 min) with UPDATE policy when consented. [KR] 동의 시 15분 이상 주기 작업을 등록·갱신합니다. */
    fun schedule(context: Context, intervalMinutes: Long = currentIntervalMinutes(context)): Boolean {
        if (!isStepConsentActive(context) || HealthConnectClient.getSdkStatus(context) != HealthConnectClient.SDK_AVAILABLE) {
            cancel(context, explicitDisable = false); return false
        }
        val safeInterval = clampInterval(intervalMinutes)
        prefs(context).edit().putBoolean(BG_ENABLED_KEY, true).putBoolean(BG_DISABLED_BY_USER_KEY, false).putLong(BG_INTERVAL_KEY, safeInterval).apply()
        val request = PeriodicWorkRequestBuilder<BackgroundStepsWorker>(safeInterval, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiresBatteryNotLow(true).build())
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(UNIQUE_WORK_NAME, ExistingPeriodicWorkPolicy.UPDATE, request)
        return true
    }

    fun onStepsConnected(context: Context) { prefs(context).edit().putBoolean(BG_DISABLED_BY_USER_KEY, false).apply(); schedule(context) }
    fun scheduleIfAutoEligible(context: Context) {
        if (isStepConsentActive(context) && !prefs(context).getBoolean(BG_DISABLED_BY_USER_KEY, false)) schedule(context)
    }

    /** [EN] Cancels unique periodic work on disconnect or explicit disable. [KR] 연결 해제·비활성화 시 고유 주기 작업을 취소합니다. */
    fun cancel(context: Context, explicitDisable: Boolean = false) {
        WorkManager.getInstance(context).cancelUniqueWork(UNIQUE_WORK_NAME)
        val editor = prefs(context).edit().putBoolean(BG_ENABLED_KEY, false)
        if (explicitDisable) {
            editor.putBoolean(BG_DISABLED_BY_USER_KEY, true)
        } else {
            editor
                .remove(BG_DISABLED_BY_USER_KEY)
                .remove(BG_LAST_SYNCED_KEY)
                .remove(BG_LAST_SYNCED_DATE_KEY)
                .remove(BG_LAST_SYNCED_COUNT_KEY)
        }
        editor.apply()
    }

    /** [EN] Returns current background sync capability and schedule status. [KR] 백그라운드 동기화 지원 및 예약 상태를 반환합니다. */
    fun status(context: Context): JSObject {
        val supported = HealthConnectClient.getSdkStatus(context) == HealthConnectClient.SDK_AVAILABLE
        val consented = isStepConsentActive(context)
        val active = supported && isBackgroundSyncConsented(context)
        val reason = when {
            !supported -> "health-connect-unavailable"
            !consented -> "not-connected"
            prefs(context).getBoolean(BG_DISABLED_BY_USER_KEY, false) || !prefs(context).getBoolean(BG_ENABLED_KEY, false) -> "disabled-by-user"
            else -> null
        }
        return JSObject().apply {
            put("supported", supported); put("enabled", active)
            put("intervalMinutes", if (active) currentIntervalMinutes(context) else JSONObject.NULL)
            put("lastSyncedAt", prefs(context).getString(BG_LAST_SYNCED_KEY, null) ?: JSONObject.NULL)
            reason?.let { put("reason", it) }
        }
    }

    /** [EN] Enables, updates, or disables periodic sync and returns status. [KR] 백그라운드 동기화 설정을 반영하고 상태를 반환합니다. */
    fun configure(context: Context, enabled: Boolean, intervalMinutes: Long?): JSObject {
        if (!enabled) { cancel(context, explicitDisable = true); return status(context) }
        schedule(context, intervalMinutes ?: currentIntervalMinutes(context))
        return status(context)
    }
}
