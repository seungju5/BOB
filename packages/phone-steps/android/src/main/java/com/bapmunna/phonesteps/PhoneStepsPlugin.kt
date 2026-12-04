package com.bapmunna.phonesteps

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.result.ActivityResult
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.records.StepsRecord
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.PermissionState
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.time.Instant
import java.time.ZoneId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject

/**
 * [EN] Reads aggregated step totals across all Health Connect data origins on any supported Android device;
 *      never records or writes steps.
 * [KR] 지원되는 모든 안드로이드 기기에서 Health Connect의 모든 데이터 출처 걸음수 합계를 읽기 전용으로 조회하며,
 *      걸음수를 기록하거나 쓰지 않습니다.
 */
@CapacitorPlugin(name = "PhoneSteps", permissions = [Permission(alias = "walkNotifications", strings = [Manifest.permission.POST_NOTIFICATIONS])])
class PhoneStepsPlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val readPermissions = HealthConnectStepsQuery.READ_PERMISSIONS
    private val permissionContract = PermissionController.createRequestPermissionResultContract()
    @Volatile private var generation = 0L
    @Volatile private var foreground = true
    private var pendingPermission: Pair<String, Long>? = null
    private val callGenerations = mutableMapOf<String, Long>()
    private lateinit var preferences: SharedPreferences
    private lateinit var walking: WalkingClient
    private val rankReads = Mutex()
    private var reminderGeneration = 0L
    private var pendingReminderPermission: Pair<String, Long>? = null
    private var resumeRefreshJob: Job? = null

    override fun load() {
        preferences = context.getSharedPreferences("warming_up_health_steps", Context.MODE_PRIVATE)
        walking = WalkingClient(context)
        WalkingReminders.schedule(context)
        BackgroundStepsScheduler.scheduleIfAutoEligible(context)
    }

    @PluginMethod fun status(call: PluginCall) = launchCall(call) { read(call, generation) }
    @PluginMethod fun readToday(call: PluginCall) = launchCall(call) { read(call, generation) }
    /** [EN] Returns WorkManager periodic background step-sync status. [KR] Android 백그라운드 걸음수 동기화 상태를 반환합니다. */
    @PluginMethod fun backgroundSyncStatus(call: PluginCall) = launchCall(call) { call.resolve(BackgroundStepsScheduler.status(context)) }
    /** [EN] Enables, updates, or cancels WorkManager periodic background step sync. [KR] Android 백그라운드 걸음수 동기화를 설정합니다. */
    @PluginMethod fun configureBackgroundSync(call: PluginCall) = launchCall(call) {
        val enabled = call.getBoolean("enabled") == true
        val intervalMinutes = call.getInt("intervalMinutes")?.toLong()
        call.resolve(BackgroundStepsScheduler.configure(context, enabled, intervalMinutes))
    }

    @PluginMethod fun readRankingToday(call: PluginCall) = launchWalking(call) { rankReads.withLock { call.resolve(readRankSnapshot()) } }
    @PluginMethod fun rankingStatus(call: PluginCall) = launchWalking(call) { call.resolve(walking.status()) }
    @PluginMethod fun rankingLink(call: PluginCall) = launchWalking(call) { call.resolve(walking.link(call.getString("code") ?: "")) }
    @PluginMethod fun rankingConfirm(call: PluginCall) = launchWalking(call) { call.resolve(walking.confirm(call.getString("consentVersion") ?: "", call.data.opt("shareTodaySteps") == true, call.data.opt("shareRanking"))) }
    @PluginMethod fun rankingBoard(call: PluginCall) = launchWalking(call) { call.resolve(walking.board()) }
    @PluginMethod fun rankingDisconnect(call: PluginCall) = launchWalking(call) { walking.disconnect(); call.resolve() }
    @PluginMethod fun heartsRequest(call: PluginCall) = launchWalking(call) {
        if (call.data.keys().asSequence().any { it !in setOf("action", "body") } || call.data.has("body") && call.getObject("body") == null) throw WalkingFailure("invalid_heart_request")
        call.resolve(walking.hearts(call.getString("action") ?: "", call.getObject("body")))
    }
    @PluginMethod fun rankingSync(call: PluginCall) = launchWalking(call) {
        rankReads.withLock {
            if (!walking.isReady()) {
                val state = walking.status()
                if (state.optBoolean("revokePending")) walking.disconnect()
                call.resolve(JSObject().put("ok", false).put("reason", "not-linked")); return@withLock
            }
            val linkRevision = walking.revision
            val healthRevision = generation
            val value = readRankSnapshot()
            when (RankingReadDecision.afterRead(value.optString("status"), healthRevision == generation, preferences.getBoolean(ENABLED_KEY, false), foreground)) {
                RankingReadDecision.Action.STALE -> throw WalkingFailure("stale_request")
                RankingReadDecision.Action.SKIP -> { call.resolve(JSObject().put("ok", false).put("reason", value.optString("status", "no-data"))); return@withLock }
                RankingReadDecision.Action.UPLOAD -> Unit
            }
            call.resolve(walking.sync(value, linkRevision,
                healthPermitted = { HealthConnectClient.getSdkStatus(context) == HealthConnectClient.SDK_AVAILABLE && HealthConnectClient.getOrCreate(context).permissionController.getGrantedPermissions().containsAll(readPermissions) },
                stillCurrent = { foreground && healthRevision == generation && preferences.getBoolean(ENABLED_KEY, false) }))
        }
    }
    @PluginMethod fun openWalkingWebApp(call: PluginCall) = launchWalking(call) {
        activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(WEB_APP_URL + "walking/")).apply { addCategory(Intent.CATEGORY_BROWSABLE) })
        call.resolve()
    }
    @PluginMethod fun walkReminderStatus(call: PluginCall) = launchWalking(call) { call.resolve(WalkingReminders.status(context)) }
    @PluginMethod fun configureWalkReminders(call: PluginCall) = launchWalking(call) {
        val enabled = call.getBoolean("enabled") == true
        if (enabled && pendingReminderPermission != null) throw WalkingFailure("permission_request_pending")
        ++reminderGeneration
        reminderInput(call) // Validate before requesting any permission.
        if (enabled && Build.VERSION.SDK_INT >= 33 && getPermissionState("walkNotifications") != PermissionState.GRANTED) {
            pendingReminderPermission = Pair(call.callbackId, reminderGeneration)
            requestPermissionForAlias("walkNotifications", call, "walkNotificationPermissionResult")
        } else call.resolve(applyReminderInput(call))
    }
    @PermissionCallback private fun walkNotificationPermissionResult(call: PluginCall) = launchWalking(call) {
        val pending = pendingReminderPermission; pendingReminderPermission = null
        if (pending == null || pending.first != call.callbackId || pending.second != reminderGeneration) throw WalkingFailure("stale_request")
        call.resolve(applyReminderInput(call))
    }
    private fun reminderInput(call: PluginCall): List<String> {
        val array = call.getArray("times") ?: throw WalkingFailure("invalid_reminder_times")
        val values = (0 until array.length()).map { array.optString(it, "") }
        if (call.getBoolean("enabled") == true && (values.isEmpty() || values.size > 4 || values.distinct().size != values.size || values.any { !WalkReminderTime.valid(it) })) throw WalkingFailure("invalid_reminder_times")
        return values
    }
    private fun applyReminderInput(call: PluginCall) = WalkingReminders.configure(context, call.getBoolean("enabled") == true, reminderInput(call), call.getBoolean("bloodSugarReminder") == true)

    private suspend fun readRankSnapshot(): JSObject {
        val revision = generation
        val window = StepWindow(Instant.now(), ZoneId.of("Asia/Seoul"))
        fun result(status: String, count: Long? = null, reason: String? = null) = snapshot(status, count, window, reason).apply { put("queriedAt", window.end.toString()) }
        if (!preferences.getBoolean(ENABLED_KEY, false)) return result("not-connected")
        if (!foreground) throw WalkingFailure("app_backgrounded")
        val availability = HealthConnectClient.getSdkStatus(context)
        if (availability != HealthConnectClient.SDK_AVAILABLE) return result("unsupported", reason = "health-connect-unavailable")
        val client = HealthConnectClient.getOrCreate(context)
        if (!client.permissionController.getGrantedPermissions().containsAll(readPermissions)) return result("permission-denied", reason = "permission-revoked")
        if (!foreground || generation != revision || !preferences.getBoolean(ENABLED_KEY, false)) throw WalkingFailure("stale_request")
        if (!window.start.isBefore(window.end)) return result("no-data")
        val value = client.aggregate(HealthConnectStepsQuery.buildAggregateRequest(window))
        if (generation != revision || !preferences.getBoolean(ENABLED_KEY, false)) throw WalkingFailure("stale_request")
        if (!client.permissionController.getGrantedPermissions().containsAll(readPermissions)) return result("permission-denied", reason = "permission-revoked")
        if (!window.isCurrent(Instant.now(), ZoneId.of("Asia/Seoul"))) return result("no-data")
        val outcome = HealthConnectStepsQuery.mapAggregatedCount(value[StepsRecord.COUNT_TOTAL])
        return result(outcome.status, outcome.count)
    }

    private fun launchWalking(call: PluginCall, block: suspend () -> Unit) {
        scope.launch {
            if (!trusted(call)) return@launch
            try { block() }
            catch (cancelled: CancellationException) { call.reject("요청이 취소됐어요.", "stale_request"); throw cancelled }
            catch (error: WalkingFailure) { call.reject("연결 상태를 확인해 주세요.", error.code) }
            catch (_: Exception) { call.reject("잠시 후 다시 확인해 주세요.", "walking_unavailable") }
        }
    }

    @PluginMethod fun connect(call: PluginCall) = launchCall(call) {
        val client = clientOrResolve(call) ?: return@launchCall
        if (pendingPermission != null) {
            call.reject("A health permission request is already open.", "PERMISSION_REQUEST_PENDING")
            return@launchCall
        }
        val requestGeneration = ++generation
        callGenerations[call.callbackId] = requestGeneration
        preferences.edit()
            .remove(EXPLICITLY_DISCONNECTED_KEY)
            .putBoolean(ENABLED_KEY, true)
            .apply()
        val requestedPermissions = HealthConnectStepsQuery.requestPermissionsFor(client)
        val granted = client.permissionController.getGrantedPermissions()
        if (!current(call, requestGeneration)) return@launchCall
        if (granted.containsAll(readPermissions)) {
            preferences.edit()
                .putBoolean(HAD_READ_PERMISSION_KEY, true)
                .putBoolean(PERMISSION_REQUESTED_KEY, true)
                .apply()
            BackgroundStepsScheduler.onStepsConnected(context)
            read(call, requestGeneration)
        } else {
            pendingPermission = Pair(call.callbackId, requestGeneration)
            try {
                startActivityForResult(call, permissionContract.createIntent(context, requestedPermissions), "healthPermissionsResult")
            } catch (error: Exception) {
                pendingPermission = null
                throw error
            }
        }
    }

    @ActivityCallback
    private fun healthPermissionsResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) { pendingPermission = null; return }
        val pending = pendingPermission
        pendingPermission = null
        if (pending == null || pending.first != call.callbackId) {
            call.reject("The permission request is no longer current.", "STALE_REQUEST")
            return
        }
        launchCall(call) {
            if (!current(call, pending.second)) return@launchCall
            val client = clientOrResolve(call) ?: return@launchCall
            // Query the current grant again instead of trusting a cached activity result.
            val granted = client.permissionController.getGrantedPermissions()
            if (!current(call, pending.second)) return@launchCall
            if (granted.containsAll(readPermissions)) {
                preferences.edit().putBoolean(HAD_READ_PERMISSION_KEY, true).putBoolean(PERMISSION_REQUESTED_KEY, true).apply()
                BackgroundStepsScheduler.onStepsConnected(context)
                read(call, pending.second)
            } else {
                preferences.edit().putBoolean(PERMISSION_REQUESTED_KEY, true).apply()
                call.resolve(snapshot("permission-denied", reason = deniedReason()))
            }
        }
    }

    private suspend fun read(call: PluginCall, requestGeneration: Long, retry: Int = 0) {
        if (!current(call, requestGeneration)) return
        var autoEnabledClient: HealthConnectClient? = null
        if (!preferences.getBoolean(ENABLED_KEY, false)) {
            autoEnabledClient = tryAutoEnableIfGranted(requestGeneration)
            if (!current(call, requestGeneration)) return
            if (!preferences.getBoolean(ENABLED_KEY, false)) {
                call.resolve(snapshot("not-connected")); return
            }
        }
        val client = autoEnabledClient ?: clientOrResolve(call) ?: return
        if (autoEnabledClient == null) {
            val granted = client.permissionController.getGrantedPermissions()
            if (!current(call, requestGeneration)) return
            if (!granted.containsAll(readPermissions)) {
                val asked = preferences.getBoolean(PERMISSION_REQUESTED_KEY, false) || preferences.getBoolean(HAD_READ_PERMISSION_KEY, false)
                call.resolve(snapshot(if (asked) "permission-denied" else "permission-required", reason = deniedReason()))
                return
            }
            preferences.edit().putBoolean(HAD_READ_PERMISSION_KEY, true).apply()
        }
        val window = StepWindow(Instant.now(), ZoneId.systemDefault())
        if (!window.start.isBefore(window.end)) {
            call.resolve(snapshot("no-data", window = window)); return
        }
        val aggregate = client.aggregate(HealthConnectStepsQuery.buildAggregateRequest(window))
        if (!current(call, requestGeneration)) return
        // Recheck after the asynchronous read, since the user can revoke at any time.
        val stillGranted = client.permissionController.getGrantedPermissions().containsAll(readPermissions)
        if (!current(call, requestGeneration)) return
        if (!stillGranted) {
            call.resolve(snapshot("permission-denied", reason = "permission-revoked")); return
        }
        if (!window.isCurrent(Instant.now(), ZoneId.systemDefault())) {
            if (retry == 0) read(call, requestGeneration, 1)
            else call.resolve(snapshot("error", reason = "provider-error"))
            return
        }
        // Empty results do not distinguish no steps, unsynced health providers, or no current records.
        val outcome = HealthConnectStepsQuery.mapAggregatedCount(aggregate[StepsRecord.COUNT_TOTAL])
        call.resolve(snapshot(outcome.status, outcome.count, window))
    }

    @PluginMethod fun disconnect(call: PluginCall) = launchCall(call) {
        generation++
        callGenerations[call.callbackId] = generation
        resumeRefreshJob?.cancel()
        resumeRefreshJob = null
        preferences.edit()
            .clear()
            .putBoolean(EXPLICITLY_DISCONNECTED_KEY, true)
            .apply()
        BackgroundStepsScheduler.cancel(context, explicitDisable = false)
        // First stop every new read/upload, then revoke the scoped rank device.
        // A failed network revoke remains durably pending and blocks future uploads.
        try { walking.disconnect() } catch (_: Exception) {}
        // Deliberately do not revokeAllPermissions/deleteRecords or alter third-party health apps.
        call.resolve(snapshot("not-connected"))
    }

    @PluginMethod fun openSettings(call: PluginCall) = launchCall(call) {
        val availability = HealthConnectClient.getSdkStatus(context)
        val intent = when {
            availability == HealthConnectClient.SDK_AVAILABLE -> Intent(HealthConnectClient.ACTION_HEALTH_CONNECT_SETTINGS)
            availability == HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED && Build.VERSION.SDK_INT < 34 ->
                Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=com.google.android.apps.healthdata"))
            else -> Intent(Settings.ACTION_SETTINGS)
        }
        try {
            activity.startActivity(intent)
            call.resolve()
        } catch (_: RuntimeException) {
            call.reject("건강 연결 설정을 열 수 없어요.", "SETTINGS_UNAVAILABLE")
        }
    }

    @PluginMethod fun openWebApp(call: PluginCall) = launchCall(call) {
        try {
            // Never place an external account page inside the privileged WebView.
            // This path is outside our health-only App Links intent filter.
            activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(WEB_APP_URL)).apply {
                addCategory(Intent.CATEGORY_BROWSABLE)
            })
            call.resolve()
        } catch (_: RuntimeException) {
            call.reject("웹앱을 열 수 없어요.", "BROWSER_UNAVAILABLE")
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        foreground = true
        notifyListeners("appResumed", JSObject())
        if (!::preferences.isInitialized) return
        resumeRefreshJob?.cancel()
        resumeRefreshJob = null
        if (!preferences.getBoolean(EXPLICITLY_DISCONNECTED_KEY, false)) {
            val resumeGeneration = generation
            // Non-prompting always-on refresh: emits `stepsUpdated` only if READ_STEPS is already granted.
            resumeRefreshJob = scope.launch {
                pushAlwaysOnStepsOnResume(resumeGeneration)
            }
        }
    }

    override fun handleOnPause() {
        foreground = false
        resumeRefreshJob?.cancel()
        resumeRefreshJob = null
        super.handleOnPause()
    }

    /**
     * [EN] Returns true only while this resume refresh matches the active generation,
     *      the app remains in the foreground, and the user has not explicitly disconnected.
     * [KR] 현재 세대(generation)가 유지되고 앱이 포그라운드 상태이며
     *      사용자가 명시적으로 연결을 해제하지 않은 경우에만 true를 반환합니다.
     */
    private fun isResumePushValid(expectedGeneration: Long): Boolean =
        foreground && generation == expectedGeneration && !preferences.getBoolean(EXPLICITLY_DISCONNECTED_KEY, false)

    /**
     * [EN] Silently checks Health Connect for an existing READ_STEPS grant without showing
     *      any OS permission prompt; if granted and not explicitly disconnected, auto-enables
     *      always-on tracking preferences and returns the HealthConnectClient.
     * [KR] OS 권한 팝업을 띄우지 않고 Health Connect의 READ_STEPS 권한 보유 여부를 조용히 확인하며,
     *      명시적 연결 해제 상태가 아니고 이미 권한이 허용된 경우 상시 측정 설정을 자동 활성화하고 클라이언트를 반환합니다.
     */
    private suspend fun tryAutoEnableIfGranted(
        expectedGeneration: Long,
        requireForeground: Boolean = false
    ): HealthConnectClient? {
        if (preferences.getBoolean(EXPLICITLY_DISCONNECTED_KEY, false)) return null
        if (requireForeground && !foreground) return null
        if (HealthConnectClient.getSdkStatus(context) != HealthConnectClient.SDK_AVAILABLE) return null
        val client = HealthConnectClient.getOrCreate(context)
        val granted = try {
            client.permissionController.getGrantedPermissions()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            return null
        }
        if (generation != expectedGeneration ||
            preferences.getBoolean(EXPLICITLY_DISCONNECTED_KEY, false) ||
            (requireForeground && !foreground)
        ) {
            return null
        }
        if (!granted.containsAll(readPermissions)) return null
        preferences.edit()
            .putBoolean(ENABLED_KEY, true)
            .putBoolean(HAD_READ_PERMISSION_KEY, true)
            .putBoolean(PERMISSION_REQUESTED_KEY, true)
            .apply()
        BackgroundStepsScheduler.scheduleIfAutoEligible(context)
        return client
    }

    /**
     * [EN] Silently verifies an existing Health Connect READ_STEPS grant on app resume,
     *      auto-enables always-on tracking without showing a permission dialog, reads today's
     *      deduplicated Health Connect steps across all connected data origins, and emits a
     *      `stepsUpdated` event for ready or no-data snapshots.
     * [KR] 앱 복귀 시 권한 팝업 없이 Health Connect의 READ_STEPS 권한을 조용히 확인해
     *      상시 측정 상태를 자동 활성화하고, 연결된 모든 출처의 중복 제거된 오늘 Health Connect 걸음수를 조회해
     *      ready 또는 no-data 스냅샷일 때 `stepsUpdated` 이벤트를 발행합니다.
     */
    private suspend fun pushAlwaysOnStepsOnResume(resumeGeneration: Long, retry: Int = 0) {
        if (!isResumePushValid(resumeGeneration)) return
        try {
            val client = tryAutoEnableIfGranted(resumeGeneration, requireForeground = true) ?: return
            if (!isResumePushValid(resumeGeneration) || !preferences.getBoolean(ENABLED_KEY, false)) return
            val window = StepWindow(Instant.now(), ZoneId.systemDefault())
            if (!window.start.isBefore(window.end)) {
                if (isResumePushValid(resumeGeneration) && preferences.getBoolean(ENABLED_KEY, false)) {
                    notifyListeners("stepsUpdated", snapshot("no-data", window = window))
                }
                return
            }
            val aggregate = client.aggregate(HealthConnectStepsQuery.buildAggregateRequest(window))
            if (!isResumePushValid(resumeGeneration) || !preferences.getBoolean(ENABLED_KEY, false)) return
            // Recheck after the asynchronous read, since the user can revoke at any time.
            val stillGranted = client.permissionController.getGrantedPermissions().containsAll(readPermissions)
            if (!isResumePushValid(resumeGeneration) || !preferences.getBoolean(ENABLED_KEY, false)) return
            if (!stillGranted) return
            if (!window.isCurrent(Instant.now(), ZoneId.systemDefault())) {
                if (retry == 0) pushAlwaysOnStepsOnResume(resumeGeneration, 1)
                return
            }
            val outcome = HealthConnectStepsQuery.mapAggregatedCount(aggregate[StepsRecord.COUNT_TOTAL])
            val payload = snapshot(outcome.status, outcome.count, window)
            if (isResumePushValid(resumeGeneration) && preferences.getBoolean(ENABLED_KEY, false)) {
                notifyListeners("stepsUpdated", payload)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            // Never surface provider errors, leak details, or fabricate steps on silent resume refresh.
        }
    }

    private fun launchCall(call: PluginCall, block: suspend () -> Unit) {
        scope.launch {
            if (!trusted(call)) return@launch
            callGenerations[call.callbackId] = generation
            try { block() }
            catch (cancelled: CancellationException) {
                call.reject("The app closed this health request.", "STALE_REQUEST")
                throw cancelled
            } catch (_: SecurityException) {
                if (callGenerations[call.callbackId] != generation) call.reject("The request was superseded.", "STALE_REQUEST")
                else {
                    // Foreground-only reads can fail after the app backgrounds even with
                    // valid permission. A provider exception is not proof of revocation.
                    val currentGrant = try {
                        if (HealthConnectClient.getSdkStatus(context) == HealthConnectClient.SDK_AVAILABLE)
                            HealthConnectClient.getOrCreate(context).permissionController.getGrantedPermissions()
                        else null
                    } catch (_: Exception) { null }
                    if (callGenerations[call.callbackId] != generation) call.reject("The request was superseded.", "STALE_REQUEST")
                    else if (currentGrant != null && !currentGrant.containsAll(readPermissions))
                        call.resolve(snapshot("permission-denied", reason = deniedReason()))
                    else call.resolve(snapshot("error", reason = "provider-error"))
                }
            } catch (_: Exception) {
                // Do not send provider errors, raw records, or identifiers to JS/logs.
                if (callGenerations[call.callbackId] != generation) call.reject("The request was superseded.", "STALE_REQUEST")
                else if (!preferences.getBoolean(ENABLED_KEY, false)) call.resolve(snapshot("not-connected"))
                else call.resolve(snapshot("error", reason = "provider-error"))
            } finally {
                callGenerations.remove(call.callbackId)
            }
        }
    }

    private fun trusted(call: PluginCall): Boolean {
        val uri = bridge.webView.url?.let(Uri::parse)
        if (uri?.scheme == "https" && uri.host == "localhost" && uri.port == -1) return true
        call.reject("Health steps is available only in the packaged app.", "UNTRUSTED_ORIGIN")
        return false
    }

    private fun current(call: PluginCall, requestGeneration: Long): Boolean {
        if (generation == requestGeneration) return true
        call.reject("The health steps request was superseded.", "STALE_REQUEST")
        return false
    }

    private fun clientOrResolve(call: PluginCall): HealthConnectClient? = when (HealthConnectClient.getSdkStatus(context)) {
        HealthConnectClient.SDK_AVAILABLE -> HealthConnectClient.getOrCreate(context)
        HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> {
            call.resolve(snapshot("unsupported", reason = "health-connect-update-required")); null
        }
        else -> { call.resolve(snapshot("unsupported", reason = "health-connect-unavailable")); null }
    }

    private fun deniedReason(): String? = if (preferences.getBoolean(HAD_READ_PERMISSION_KEY, false)) "permission-revoked" else null

    private fun snapshot(status: String, count: Long? = null, window: StepWindow? = null, reason: String? = null): JSObject {
        val now = Instant.now()
        val period = window ?: StepWindow(now, ZoneId.systemDefault())
        return JSObject().apply {
            put("schemaVersion", 1)
            put("status", status)
            put("count", count ?: JSONObject.NULL)
            put("localDate", period.date.toString())
            put("timeZone", period.zone.id)
            put("updatedAt", if (window == null) JSONObject.NULL else now.toString())
            put("source", HealthConnectStepsQuery.SOURCE_ID)
            put("partialDay", false)
            put("trackingSince", JSONObject.NULL)
            reason?.let { put("reason", it) }
        }
    }

    override fun handleOnDestroy() {
        generation++
        resumeRefreshJob?.cancel()
        resumeRefreshJob = null
        scope.cancel()
        super.handleOnDestroy()
    }

    companion object {
        private const val WEB_APP_URL = "https://warming-up-bapmunna.web.app/"
        private const val ENABLED_KEY = "enabled"
        private const val HAD_READ_PERMISSION_KEY = "hadReadPermission"
        private const val PERMISSION_REQUESTED_KEY = "permissionRequested"
        private const val EXPLICITLY_DISCONNECTED_KEY = "explicitly_disconnected"
    }
}
