"use client";

/**
 * [EN] Loopback-only View banner on /home/ showing the latest threshold-only
 *      SmartThings PAT verification result from sessionStorage.
 *      Always returns null outside localhost/127.0.0.1 and never displays raw watts.
 * [KR] 로컬(localhost) 전용 /home/ 검증 배너 컴포넌트입니다.
 *      sessionStorage의 판정 결과만 표시하며, 운영 도메인에서는 항상 null을 반환합니다.
 */
import Link from "next/link";
import { useMemo, useSyncExternalStore } from "react";
import { PowerNotice } from "@/components/SmartThingsAccountCard";
import {
  clearLocalPatSignal,
  isLocalLoopbackHost,
  loadLocalPatSignal,
  LOCAL_PAT_SIGNAL_KEY,
} from "@/lib/smartthings/pat-types";
import { formatDeviceTime } from "@/lib/smartthings/presentation";

const kindLabel = {
  recognized: "실물 전력 플러그",
  virtual: "가상 기기 · 테스트용",
  unknown: "종류 미확인 기기",
} as const;

const subscribe = (onChange: () => void) => {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(LOCAL_PAT_SIGNAL_KEY, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(LOCAL_PAT_SIGNAL_KEY, onChange);
    window.removeEventListener("storage", onChange);
  };
};

const serverSnapshot = () => null;

const clientSnapshot = () => {
  if (!isLocalLoopbackHost() || typeof globalThis.sessionStorage === "undefined") return null;
  try {
    return globalThis.sessionStorage.getItem(LOCAL_PAT_SIGNAL_KEY);
  } catch {
    return null;
  }
};

export function SmartThingsPatHomeBanner() {
  const raw = useSyncExternalStore(subscribe, clientSnapshot, serverSnapshot);
  const signal = useMemo(() => (raw ? loadLocalPatSignal() : null), [raw]);

  if (!signal) return null;

  const cookingAtIso = new Date(signal.measuredAt ?? signal.checkedAt).toISOString();

  return (
    <section
      className="mt-5 rounded-[1.75rem] border-2 border-dashed border-cocoa/35 bg-paper p-5"
      aria-label="로컬 SmartThings PAT 전력 검증 상태"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="rounded-full bg-butter px-3 py-1 text-[13px] font-bold text-cocoa">
          로컬 PAT 실시간 검증
        </span>
        <span className="text-[13px] font-semibold text-muted">
          {kindLabel[signal.deviceKind]}
        </span>
      </div>

      <h2 className="mt-2.5 text-[18px] font-extrabold text-cocoa">{signal.deviceLabel}</h2>
      <p className="mt-1 text-[14px] text-muted">
        조회 시각 {formatDeviceTime(signal.checkedAt)} (한국 시간)
        {signal.measuredAt ? ` · 측정 시각 ${formatDeviceTime(signal.measuredAt)}` : ""}
      </p>

      {signal.cooking === true ? (
        <PowerNotice at={cookingAtIso} />
      ) : (
        <p
          role="status"
          className="mt-3 rounded-xl bg-butter-soft p-3 text-[15px] font-semibold text-cocoa"
        >
          {signal.cooking === false
            ? "전력 데이터 정상 수신 중 · 현재 보온·대기 상태예요 (평소 대비 취사 패턴 감지 시 자동 표시)"
            : signal.hasPowerData
              ? "전력 데이터는 수신됐지만 현재 취사 판정 기록이 없어요."
              : "아직 수신된 전력 측정 기록이 없어요."}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <Link
          href="/connect/"
          className="inline-flex min-h-10 items-center rounded-full bg-butter-soft px-4 text-[14px] font-bold text-cocoa hover:bg-butter"
        >
          연결 화면에서 다시 조회
        </Link>
        <button
          type="button"
          onClick={() => clearLocalPatSignal()}
          className="min-h-10 rounded-full border border-line px-4 text-[14px] font-semibold text-muted hover:text-cocoa"
        >
          표시 지우기
        </button>
      </div>
    </section>
  );
}
