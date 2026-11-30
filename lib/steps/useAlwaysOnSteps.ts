'use client';

/**
 * [EN] Controller hook managing 24-hour always-on native step tracking via PhoneSteps
 *      (Apple HealthKit Background Delivery / CoreMotion CMPedometer / Android Health Connect).
 * [KR] 네이티브 PhoneSteps 플러그인을 통해 24시간 상시 걸음수 측정 세션
 *      (status 조회, stepsUpdated 실시간 수신, appResumed 및 15초 주기 갱신)을 관리하는 컨트롤러 훅입니다.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isPhoneStepsNativeAvailable, PhoneSteps } from '@bapmunna/phone-steps';
import { seniorPhoneSteps } from './consent';
import { createStepsSession, type StepsView } from './session';
import { emptySteps } from './state';

const subscribePlatform = () => () => {};
const serverPlatform = () => false;

/**
 * [EN] SSR-safe detector for whether the native Capacitor PhoneSteps plugin is available.
 * [KR] 네이티브 Capacitor PhoneSteps 플러그인 사용 가능 여부를 SSR 안전하게 반환합니다.
 */
export function usePhoneStepsNative(): boolean {
  return useSyncExternalStore(subscribePlatform, isPhoneStepsNativeAvailable, serverPlatform);
}

/**
 * [EN] Automatically starts and maintains an always-on native steps session when active.
 * [KR] 네이티브 환경이 활성화되면 마운트 시 자동으로 상시 걸음수 세션을 시작하고 유지합니다.
 */
export function useAlwaysOnNativeSteps(enabled: boolean) {
  const [view, setView] = useState<StepsView>(() => ({ snapshot: emptySteps(), busy: enabled }));
  const [settingsError, setSettingsError] = useState(false);
  const session = useRef<ReturnType<typeof createStepsSession> | null>(null);

  useEffect(() => {
    if (!enabled) {
      session.current = null;
      return;
    }

    const controller = createStepsSession(seniorPhoneSteps, setView);
    session.current = controller;
    void controller.run('status');

    const refresh = () => {
      if (document.visibilityState === 'visible') {
        controller.invalidateDate();
        void controller.run('readToday');
      }
    };
    const onClock = () => {
      if (controller.invalidateDate()) refresh();
    };

    let disposed = false;
    let removeResume: (() => Promise<void>) | undefined;
    let removeStepsUpdated: (() => Promise<void>) | undefined;

    void PhoneSteps.addListener('appResumed', refresh)
      .then((handle) => {
        if (disposed) void handle.remove();
        else removeResume = () => handle.remove();
      })
      .catch(() => {
        /* Visibility/focus and 15s fallback refresh remain active. */
      });

    void PhoneSteps.addListener('stepsUpdated', (nextSnapshot) => {
      if (!disposed) controller.applyLiveSnapshot(nextSnapshot);
    })
      .then((handle) => {
        if (disposed) void handle.remove();
        else removeStepsUpdated = () => handle.remove();
      })
      .catch(() => {
        /* 15s foreground fallback refresh remains active. */
      });

    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    const clockTimer = setInterval(onClock, 15_000);
    const fallbackTimer = setInterval(refresh, 15_000);

    return () => {
      controller.dispose();
      session.current = null;
      disposed = true;
      void removeResume?.();
      void removeStepsUpdated?.();
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
      clearInterval(clockTimer);
      clearInterval(fallbackTimer);
    };
  }, [enabled]);

  const connect = useCallback(() => {
    setSettingsError(false);
    void session.current?.run('connect');
  }, []);

  const refreshNow = useCallback(() => {
    setSettingsError(false);
    void session.current?.run('readToday');
  }, []);

  const openSettings = useCallback(() => {
    setSettingsError(false);
    void seniorPhoneSteps.openSettings().catch(() => setSettingsError(true));
  }, []);

  return { view, settingsError, connect, refreshNow, openSettings };
}
