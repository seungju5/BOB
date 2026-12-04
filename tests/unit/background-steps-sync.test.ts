/**
 * [EN] Unit tests verifying web fallback safety, iOS BGAppRefreshTask configuration,
 *      Android WorkManager periodic step-sync consent, boot recovery, and all-origins Health Connect contracts.
 * [KR] 웹 폴백 안전성, iOS BGAppRefreshTask 구성, Android WorkManager 주기적
 *      걸음수 동기화의 동의·재부팅 복구·전체 출처 Health Connect 불변 조건을 검증하는 단위 테스트입니다.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PhoneSteps, type BackgroundSyncStatus } from "@bapmunna/phone-steps";

const repoRoot = path.resolve(process.cwd());
const readText = (relPath: string) => readFileSync(path.join(repoRoot, relPath), "utf8");

describe("native background step-sync web fallback", () => {
  it("returns safe unsupported status without touching network or storage", async () => {
    let fetchCalls = 0;
    let storageReads = 0;
    const originalFetch = globalThis.fetch;
    const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error("Network must never be called in web background sync fallback");
    }) as typeof fetch;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        storageReads += 1;
        throw new Error("Storage must never be read in web background sync fallback");
      },
    });

    try {
      const expected: BackgroundSyncStatus = {
        supported: false,
        enabled: false,
        intervalMinutes: null,
        lastSyncedAt: null,
        reason: "native-unavailable",
      };
      expect(await PhoneSteps.backgroundSyncStatus()).toEqual(expected);
      expect(await PhoneSteps.configureBackgroundSync({ enabled: true, intervalMinutes: 30 })).toEqual(expected);
      expect(await PhoneSteps.configureBackgroundSync({ enabled: false })).toEqual(expected);
      expect(fetchCalls).toBe(0);
      expect(storageReads).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
});

describe("iOS BGAppRefreshTask periodic step-sync contract", () => {
  const infoPlist = readText("mobile-ios/ios/App/App/Info.plist");
  const appDelegate = readText("mobile-ios/ios/App/App/AppDelegate.swift");
  const bgSyncSwift = readText("packages/phone-steps/ios/Sources/PhoneStepsPlugin/BackgroundStepSync.swift");
  const iosPlugin = readText("packages/phone-steps/ios/Sources/PhoneStepsPlugin/PhoneStepsPlugin.swift");

  it("declares BGTaskSchedulerPermittedIdentifiers and UIBackgroundModes fetch in Info.plist", () => {
    expect(infoPlist).toContain("<key>BGTaskSchedulerPermittedIdentifiers</key>");
    expect(infoPlist).toContain("<string>com.bapmunna.app.steps-refresh</string>");
    expect(infoPlist).toContain("<key>UIBackgroundModes</key>");
    expect(infoPlist).toContain("<string>fetch</string>");
    // Preserves existing health, motion, and URL scheme keys.
    expect(infoPlist).toContain("<key>NSHealthShareUsageDescription</key>");
    expect(infoPlist).toContain("<key>NSMotionUsageDescription</key>");
    expect(infoPlist).toContain("<key>CFBundleURLTypes</key>");
  });

  it("registers BGTaskScheduler at launch and schedules on background transition in AppDelegate", () => {
    expect(appDelegate).toContain("import BackgroundTasks");
    expect(appDelegate).toContain("com.bapmunna.app.steps-refresh");
    expect(appDelegate).toContain("BGTaskScheduler.shared.register(");
    expect(appDelegate).toContain("#available(iOS 13.0, *)");
    expect(appDelegate).toMatch(/didFinishLaunchingWithOptions[\s\S]*registerBackgroundStepRefresh\(\)/);
    expect(appDelegate).toMatch(/applicationDidEnterBackground[\s\S]*scheduleBackgroundStepRefreshIfConsented\(\)/);
  });

  it("enforces consent, expirationHandler, completion, cancellation, and no PII logging on iOS", () => {
    expect(bgSyncSwift).toContain('public static let taskIdentifier = "com.bapmunna.app.steps-refresh"');
    expect(bgSyncSwift).toContain("public static let minIntervalMinutes = 15");
    expect(bgSyncSwift).toContain("task.expirationHandler");
    expect(bgSyncSwift).toContain("task.setTaskCompleted(success:");
    expect(bgSyncSwift).toContain("BGTaskScheduler.shared.cancel(taskRequestWithIdentifier:");
    expect(bgSyncSwift).toContain("isStepConsentActive()");
    expect(bgSyncSwift).toContain("hasConfirmedSharingConsent()");
    expect(bgSyncSwift).toContain("record.confirmed, !record.revokePending");
    expect(bgSyncSwift).not.toMatch(/\b(print|NSLog|os_log)\s*\(/);
  });

  it("wires iOS PhoneStepsPlugin methods, auto-scheduling on connect/resume, immediate pedometer push, and cancel on disconnect", () => {
    expect(iosPlugin).toContain('CAPPluginMethod(name: "backgroundSyncStatus"');
    expect(iosPlugin).toContain('CAPPluginMethod(name: "configureBackgroundSync"');
    expect(iosPlugin).toContain("@objc public func backgroundSyncStatus(");
    expect(iosPlugin).toContain("@objc public func configureBackgroundSync(");
    expect(iosPlugin).toContain("BackgroundStepSync.shared.enableAndScheduleIfConsented(");
    expect(iosPlugin).toContain("BackgroundStepSync.shared.scheduleNextRefreshIfConsented()");
    expect(iosPlugin).toContain("BackgroundStepSync.shared.cancelPendingTasks(explicitDisable: false)");
    expect(iosPlugin).toContain("pushPedometerTodaySnapshotIfActive()");
  });
});

describe("Android WorkManager periodic step-sync & boot recovery contract", () => {
  const gradle = readText("packages/phone-steps/android/build.gradle");
  const queryKt = readText("packages/phone-steps/android/src/main/java/com/bapmunna/phonesteps/HealthConnectStepsQuery.kt");
  const workerKt = readText("packages/phone-steps/android/src/main/java/com/bapmunna/phonesteps/BackgroundStepsWorker.kt");
  const receiverKt = readText("packages/phone-steps/android/src/main/java/com/bapmunna/phonesteps/WalkReminderReceiver.kt");
  const androidPlugin = readText("packages/phone-steps/android/src/main/java/com/bapmunna/phonesteps/PhoneStepsPlugin.kt");

  it("includes androidx.work:work-runtime-ktx in android build.gradle", () => {
    expect(gradle).toContain("androidx.work:work-runtime-ktx:");
  });

  it("queries all Android Health Connect origins with optional background read permission and never fabricates 0", () => {
    expect(queryKt).toContain("dataOriginFilter = emptySet()");
    expect(queryKt).toContain("PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND");
    expect(queryKt).toContain("FEATURE_READ_HEALTH_DATA_IN_BACKGROUND");
    expect(queryKt).toContain('StepAggregationOutcome(status = "no-data", count = null)');
  });

  it("enforces >= 15 min PeriodicWorkRequest, unique work name, consent gate, and cancellation", () => {
    expect(workerKt).toContain('const val UNIQUE_WORK_NAME = "com.bapmunna.app.steps_periodic_sync"');
    expect(workerKt).toContain("const val MIN_INTERVAL_MINUTES = 15L");
    expect(workerKt).toContain("const val DEFAULT_INTERVAL_MINUTES = 30L");
    expect(workerKt).toContain("PeriodicWorkRequestBuilder<BackgroundStepsWorker>");
    expect(workerKt).toContain("ExistingPeriodicWorkPolicy.UPDATE");
    expect(workerKt).toContain("WorkManager.getInstance(context).cancelUniqueWork(UNIQUE_WORK_NAME)");
    expect(workerKt).toContain("isBackgroundSyncConsented(applicationContext)");
    expect(workerKt).toContain("walking.isReady()");
    expect(workerKt).not.toMatch(/\b(Log\.[a-z]|println)\s*\(/);
  });

  it("restores eligible background step sync after boot, timezone/time change, or app update", () => {
    expect(receiverKt).toContain("Intent.ACTION_BOOT_COMPLETED");
    expect(receiverKt).toContain("Intent.ACTION_MY_PACKAGE_REPLACED");
    expect(receiverKt).toContain("BackgroundStepsScheduler.scheduleIfAutoEligible(context)");
  });

  it("wires Android PhoneStepsPlugin methods, connect/resume scheduling, and disconnect cancellation", () => {
    expect(androidPlugin).toContain("@PluginMethod fun backgroundSyncStatus(");
    expect(androidPlugin).toContain("@PluginMethod fun configureBackgroundSync(");
    expect(androidPlugin).toContain("HealthConnectStepsQuery.requestPermissionsFor(client)");
    expect(androidPlugin).toContain("BackgroundStepsScheduler.onStepsConnected(context)");
    expect(androidPlugin).toContain("BackgroundStepsScheduler.scheduleIfAutoEligible(context)");
    expect(androidPlugin).toContain("BackgroundStepsScheduler.cancel(context, explicitDisable = false)");
  });
});
