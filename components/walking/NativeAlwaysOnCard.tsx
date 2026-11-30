'use client';

/**
 * [EN] Native always-on step card rendered inside "오늘의 걸음" when running inside the
 *      installed iOS/Android Capacitor app (replaces the manual web accelerometer card).
 * [KR] 설치형 iOS/Android 앱에서 "오늘의 걸음" 화면에 표시되는 24시간 상시 걸음수 카드입니다.
 *      웹 전용 수동 산책 시작/종료 버튼을 숨기고 하드웨어 상시 자동 측정 상태를 보여 줍니다.
 */
import type { PhoneStepsSnapshot } from '@bapmunna/phone-steps';
import { IconSmartphone } from '@/components/icons';
import { stepsMessage } from '@/lib/steps/state';
import styles from './motion-walk.module.css';

type Props = {
  snapshot: PhoneStepsSnapshot;
  busy: boolean;
  settingsError: boolean;
  onConnect: () => void;
  onRefresh: () => void;
  onOpenSettings: () => void;
};

export function NativeAlwaysOnCard({
  snapshot,
  busy,
  settingsError,
  onConnect,
  onRefresh,
  onOpenSettings,
}: Props) {
  const canConnect = snapshot.status === 'not-connected' || snapshot.status === 'permission-required';
  const connected = snapshot.status === 'ready' || snapshot.status === 'no-data' || snapshot.status === 'error';
  const canOpenSettings =
    snapshot.status === 'permission-denied' ||
    snapshot.status === 'no-data' ||
    snapshot.reason === 'health-connect-update-required';

  const checkedTime = snapshot.updatedAt
    ? new Intl.DateTimeFormat('ko', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: snapshot.timeZone,
      }).format(new Date(snapshot.updatedAt))
    : null;

  const sourceLabel =
    snapshot.source === 'ios-healthkit'
      ? 'Apple 건강 · 동작 센서'
      : snapshot.source === 'android-health-connect'
        ? '삼성 헬스 · Health Connect'
        : '휴대폰 상시 걸음 센서';

  const readyCount = snapshot.status === 'ready' && snapshot.count !== null ? snapshot.count : null;

  return (
    <section className={styles.counter} aria-labelledby="native-always-on-title">
      <div className={styles.sourceRow}>
        <div className={styles.source}>
          <IconSmartphone aria-hidden />
          {sourceLabel}
        </div>
        {connected && !busy ? <span className={styles.livePill}>● 상시 자동 측정 중</span> : null}
      </div>

      <h2 id="native-always-on-title">오늘 상시 걸음</h2>

      <p
        className={styles.number}
        aria-label={readyCount === null ? '상시 걸음수 확인 중' : `오늘 상시 걸음 ${readyCount}걸음`}
      >
        <strong>{readyCount === null ? '—' : readyCount.toLocaleString('ko-KR')}</strong> 걸음
      </p>

      <p role="status" aria-live="polite" aria-busy={busy} className={styles.status}>
        {busy && readyCount === null
          ? '오늘 상시 걸음수를 확인하고 있어요.'
          : canConnect
            ? '최초 1회만 허용하면 화면을 잠그거나 앱을 닫아도 휴대폰이 24시간 자동으로 걸음을 기록해요.'
            : snapshot.status === 'ready'
              ? `● 상시 자동 측정 중 · 시작 버튼을 누르지 않아도 휴대폰이 자동으로 걸음을 기록해요.${checkedTime ? ` (${checkedTime} 확인)` : ''}`
              : stepsMessage(snapshot)}
      </p>

      <div className={styles.actions}>
        {canConnect ? (
          <button type="button" className={styles.primary} disabled={busy} onClick={onConnect}>
            {busy ? '권한 확인 중…' : '상시 걸음수 측정 1회 허용하기'}
          </button>
        ) : null}

        {connected ? (
          <button type="button" className={styles.stop} disabled={busy} onClick={onRefresh}>
            {busy ? '걸음수 확인 중…' : '지금 바로 새로고침'}
          </button>
        ) : null}

        {canOpenSettings ? (
          <button type="button" className={styles.stop} disabled={busy} onClick={onOpenSettings}>
            {snapshot.reason === 'health-connect-update-required'
              ? 'Health Connect 설치·업데이트'
              : '휴대폰 설정 열기'}
          </button>
        ) : null}
      </div>

      {settingsError ? (
        <p role="alert" className={styles.status}>
          설정을 열지 못했어요. 건강 앱 또는 휴대폰 설정에서 밥뭇나의 걸음수 읽기 권한을 확인해 주세요.
        </p>
      ) : null}
    </section>
  );
}
