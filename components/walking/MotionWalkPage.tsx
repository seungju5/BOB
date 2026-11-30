'use client';

/**
 * [EN] "오늘의 걸음" screen supporting 24-hour always-on native step tracking via PhoneSteps
 *      inside the installed iOS/Android Capacitor app, with browser foreground DeviceMotion fallback on web.
 * [KR] 설치형 iOS/Android 앱에서는 PhoneSteps 기반 24시간 상시 자동 걸음수 측정을 제공하고,
 *      일반 웹 브라우저에서는 포그라운드 움직임 센서 폴백과 설치 앱 안내를 함께 제공하는 "오늘의 걸음" 화면입니다.
 */
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useMode } from '@/lib/data/mode';
import { useFirebaseAccount } from '@/lib/data/firebase';
import { Logo } from '@/components/Mascot';
import { IconChevronLeft, IconClock, IconSmartphone } from '@/components/icons';
import { BrowserWalkSession, initialWalkScreen, type WalkPhase } from '@/lib/walking/motion-session';
import { useNow } from '@/lib/demo/store';
import { kstDate } from '@/lib/judge/time';
import { motionStepsOn, type MotionWalk } from '@/lib/walking/motion-diary';
import { stepsMessage } from '@/lib/steps/state';
import { useAlwaysOnNativeSteps, usePhoneStepsNative } from '@/lib/steps/useAlwaysOnSteps';
import { NativeAlwaysOnCard } from './NativeAlwaysOnCard';
import styles from './motion-walk.module.css';

const messages: Record<WalkPhase, string> = {
  idle: '휴대폰을 들고 산책을 시작해 보세요.',
  permission: '휴대폰에서 동작 접근을 허용해 주세요.',
  waiting: '휴대폰의 움직임 센서를 확인하고 있어요.',
  measuring: '측정 중이에요. 처음 몇 걸음은 함께 반영돼요.',
  quiet: '다음 움직임을 기다려요. 이 화면에서 다시 걸으면 측정이 이어져요.',
  finishing: '산책 기록을 확인하고 있어요.',
  finished: '산책 측정을 마쳤어요.',
  hidden: '산책 화면을 벗어나 측정을 멈췄어요.',
  'no-signal': '움직임 신호가 오지 않아 멈췄어요. 휴대폰의 동작 센서 접근을 확인하고 다시 시작해 주세요.',
  denied: '동작 접근이 꺼져 있어요. 브라우저의 사이트 권한에서 동작 센서를 허용하고 다시 시작해 주세요.',
  unsupported: '이 환경에서는 움직임 센서를 사용할 수 없어요. 휴대폰의 밥뭇나에서 열어 주세요.',
  occupied: '다른 산책 화면에서 측정 중이에요. 그 화면에서 측정을 마치거나 닫은 뒤 잠시 후 다시 시작해 주세요.',
  'storage-error': '산책을 저장할 수 없어 측정을 멈췄어요. 브라우저 저장 권한과 남은 공간을 확인해 주세요.',
};

function HistoryRow({ walk }: { walk: MotionWalk }) {
  const date = new Date(walk.startedAt);
  return <li>
    <time dateTime={date.toISOString()}>{date.toLocaleDateString('ko-KR', { year:'numeric', month:'long', day:'numeric' })} <small>{date.toLocaleTimeString('ko-KR', { hour:'numeric', minute:'2-digit' })} 시작</small></time>
    <strong>{walk.steps.toLocaleString('ko-KR')}걸음</strong>
  </li>;
}

export function MotionWalkPage() {
  return <Suspense fallback={<p role="status">산책 기록을 확인하고 있어요.</p>}><MotionWalkScope /></Suspense>;
}

function MotionWalkScope() {
  const params = useSearchParams();
  const mode = useMode();
  const native = usePhoneStepsNative();
  const deviceOnly = params.get('local') === '1' || native;
  const account = useFirebaseAccount(!deviceOnly && mode === 'live');
  if (!deviceOnly && (mode === undefined || (mode === 'live' && account.loading))) {
    return <p role="status">산책 기록을 확인하고 있어요.</p>;
  }
  if (!deviceOnly && mode === 'live' && (!account.user?.verified || !account.profile)) {
    return <main className="grid gap-4 p-6"><h1 className="text-2xl font-bold">내 걸음 측정</h1>
      <Link href="/login/" className="min-h-12 underline">내 계정으로 로그인</Link>
      <Link href="/walking/steps/?local=1" className="min-h-12 underline">이 기기에서만 측정하기</Link></main>;
  }
  const owner = !deviceOnly && mode === 'live' ? account.user?.uid : undefined;
  return <WalkRecorder key={native ? 'native' : (owner ?? 'local')} owner={owner} native={native} />;
}

function WalkRecorder({ owner, native }: { owner?: string; native: boolean }) {
  const [view, setView] = useState(initialWalkScreen);
  const now = useNow();
  const todayCount = now ? motionStepsOn(view.walks, kstDate(now)) : null;
  const [showAll, setShowAll] = useState(false);
  const session = useRef<BrowserWalkSession | null>(null);
  const nativeSteps = useAlwaysOnNativeSteps(native);

  useEffect(() => {
    if (native) return;
    const current = new BrowserWalkSession(setView, owner);
    session.current = current;
    return () => { current.dispose(); session.current = null; };
  }, [native, owner]);

  const recording = view.phase === 'waiting' || view.phase === 'measuring' || view.phase === 'quiet';
  const busy = view.phase === 'permission' || view.phase === 'finishing';
  const complete = view.phase === 'hidden' || view.phase === 'finished' || view.phase === 'no-signal';

  const nativeSnapshot = nativeSteps.view.snapshot;
  const nativeBusy = nativeSteps.view.busy;
  const nativeCount = nativeSnapshot.status === 'ready' && nativeSnapshot.count !== null ? nativeSnapshot.count : null;
  const nativeNeedsPermission =
    nativeSnapshot.status === 'not-connected' || nativeSnapshot.status === 'permission-required';

  return <main className={styles.page}>
    <header className={styles.header}><Link href="/" aria-label="밥뭇나 홈"><Logo/></Link><Link href="/walking/"><IconChevronLeft aria-hidden/>워밍이의 산책</Link></header>
    <h1>오늘의 걸음</h1>

    <section aria-label="오늘 저장한 걸음" className={styles.daily}>
      {native ? (
        <>
          <p>
            {nativeCount !== null
              ? <><strong>{nativeCount.toLocaleString('ko-KR')}걸음</strong> · 오늘 상시 걸음 합계</>
              : nativeBusy
                ? '오늘 상시 걸음수를 확인하고 있어요.'
                : nativeNeedsPermission
                  ? '아래에서 1회만 허용하면 오늘 걸음이 자동으로 표시돼요.'
                  : stepsMessage(nativeSnapshot)}
          </p>
          <span className={nativeCount !== null || nativeSnapshot.status === 'no-data' ? styles.alwaysOnNote : undefined}>
            {nativeCount !== null || nativeSnapshot.status === 'no-data'
              ? '● 상시 자동 측정 중 · 시작 버튼을 누르지 않아도 휴대폰이 자동으로 걸음을 기록해요'
              : '설치형 앱 24시간 상시 걸음수 · Apple 건강 / CoreMotion / 삼성 헬스'}
          </span>
        </>
      ) : (
        <>
          <p>{view.history === 'loading' ? '기록을 확인하고 있어요.' : view.history === 'error' ? '산책 기록을 열 수 없어요.' : todayCount === null ? '오늘 측정해 저장한 산책이 아직 없어요.' : <><strong>{todayCount.toLocaleString('ko-KR')}걸음</strong> · 오늘 산책 합계</>}</p>
          <span>이 휴대폰에서 측정한 걸음 · 한국 시간 기준</span>
        </>
      )}
    </section>

    {native ? (
      <>
        <p className={styles.intro}>
          설치된 밥뭇나 앱에서는 화면을 잠그거나 다른 앱으로 이동해도 휴대폰이 24시간 자동으로 걸음을 기록해요.
        </p>
        <NativeAlwaysOnCard
          snapshot={nativeSnapshot}
          busy={nativeBusy}
          settingsError={nativeSteps.settingsError}
          onConnect={nativeSteps.connect}
          onRefresh={nativeSteps.refreshNow}
          onOpenSettings={nativeSteps.openSettings}
        />
      </>
    ) : (
      <>
        <p className={styles.intro}>
          산책 화면을 열어 둔 동안 휴대폰의 움직임으로 걸음을 세요. 웹 브라우저에서는 화면을 잠그거나 다른 앱으로 가면 측정이 멈춰요.
        </p>
        <aside className={styles.appNotice} aria-label="24시간 상시 걸음수 안내">
          <p>
            <strong>24시간 자동 걸음수는 설치형 앱에서 자동 동작해요.</strong> 웹 브라우저(Safari·Chrome)는 OS 보안 정책상 화면을 켜 둔 동안만 센서를 읽을 수 있어요. 설치된 iPhone·Android 앱에서는 시작 버튼을 누르지 않아도 백그라운드에서 자동으로 기록돼요.
          </p>
          <Link href="/health/" className={styles.textButton}>설치형 앱 걸음수 안내 보기</Link>
        </aside>
        <section className={styles.counter} aria-labelledby="motion-walk-count-title">
          <div className={styles.source}><IconSmartphone aria-hidden/>내 휴대폰 센서</div>
          <h2 id="motion-walk-count-title">이번 산책</h2>
          <p className={styles.number} aria-label={view.steps === null ? '측정값 없음' : '이번 산책 '+view.steps+'걸음'}>
            <strong>{view.steps === null ? '—' : view.steps.toLocaleString('ko-KR')}</strong> 걸음
          </p>
          <p role="status" className={styles.status}>{messages[view.phase]} {complete && (view.steps ?? 0) > 0 ? '걸은 기록은 이 기기에 저장했어요.' : complete && view.steps === 0 ? '감지된 걸음이 없어요.' : ''}</p>
          {view.pendingSave
            ? <button type="button" className={styles.primary} disabled={busy} onClick={() => void session.current?.retrySave()}>기록 다시 저장</button>
            : recording
              ? <button type="button" className={styles.stop} onClick={() => session.current?.stop()}>산책 마치기</button>
              : <button type="button" className={styles.primary} disabled={busy} onClick={() => void session.current?.start()}>{busy ? '확인 중…' : '산책 측정 시작'}</button>}
        </section>
        <section className={styles.history} aria-labelledby="motion-history-title">
          <h2 id="motion-history-title"><IconClock aria-hidden/>내 산책 기록</h2>
          <p>{owner ? "이 기기에서 내 계정으로 측정한 산책이에요." : "가족에게 공유하지 않는 이 기기의 산책이에요."}</p>
          {view.history === 'loading' ? <p>기록을 불러오고 있어요.</p> : view.history === 'error' ? <p>기록을 열 수 없어요. <button type="button" className={styles.textButton} onClick={() => void session.current?.refresh()}>다시 확인</button></p>
            : view.walks.length ? <><ul>{(showAll ? view.walks : view.walks.slice(0, 4)).map(walk => <HistoryRow key={walk.id} walk={walk}/>)}</ul>
              {view.walks.length > 4 && <button type="button" className={styles.textButton} onClick={() => setShowAll(!showAll)}>{showAll ? '최근 기록만 보기' : '전체 산책 보기'}</button>}</>
            : <p className={styles.empty}>{recording && (view.steps ?? 0) > 0 ? '산책을 마치면 여기에 보여요.' : '아직 저장한 산책이 없어요.'}</p>}
        </section>
      </>
    )}

    <footer className={styles.footer}>
      <Link href="/health/privacy/">걸음수 이용 안내</Link>
      {native ? <Link href="/health/">걸음수 연결 · 랭킹</Link> : null}
      <Link href="/walking/demo/">가상 걸음 예시 체험</Link>
    </footer>
  </main>;
}
