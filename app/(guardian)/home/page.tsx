"use client";

import Link from "next/link";
import { ImpactConnectionLinks } from "@/components/ImpactConnectionLinks";
import { ALERT_PRIORITY, ALERT_TONE, alertCopy, AlertShortcut, fmtDateLong, hasAlertCall, withWa } from "@/components/guardian";
import { IconArrowRight, IconBell, IconClock, IconPhone, IconSuitcase } from "@/components/icons";
import { Logo } from "@/components/Mascot";
import { HomeLoadingCompanion } from "@/components/companions/CookerCompanion";
import { HomeMealWeek } from "@/components/HomeMealWeek";
import { SmartThingsPatHomeBanner } from "@/components/SmartThingsPatHomeBanner";
import { buttonClass, Skeleton } from "@/components/ui";
import { countMissedMeals } from "@/lib/judge/evaluateAlerts";
import { kstDate } from "@/lib/judge/time";
import { useApp } from "@/lib/data/useApp";
import { recentSlots, unackedAlerts } from "@/lib/data/view";

export default function HomePage() {
  const { view, now, actions } = useApp();
  if (!view || !now) {
    return (
      <main className="flex min-w-0 flex-col gap-4 overflow-x-clip p-6">
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-20 w-60" />
        <Skeleton className="h-36" />
        <Skeleton className="h-24" />
        <HomeLoadingCompanion />
      </main>
    );
  }

  const today = kstDate(now);
  const relation = view.senior.relation;
  const away = view.absences.find((a) => a.startDate <= today && today <= a.endDate);
  const alerts = unackedAlerts(view).sort((a, b) => ALERT_PRIORITY.indexOf(a.type) - ALERT_PRIORITY.indexOf(b.type));
  // Weekly reports stay in the notification inbox; keep urgent notices on home.
  const top = alerts.find((alert) => alert.type !== "weekly_report");
  const callInAlert = hasAlertCall(top?.type, view.senior.phone);
  const copy = top
    ? alertCopy(top.type, relation, {
        missed: countMissedMeals(recentSlots(view, now, 3)),
        fasting: view.alertSettings.fastingHours,
        emergency: view.alertSettings.emergencyHours,
        plugRegistered: !!view.plug.deviceId,
        payload: top.payload,
        issuedAt: top.triggeredAt,
      })
    : null;

  return (
    <main className="flex min-w-0 flex-col overflow-x-clip px-5 pt-4 pb-6">
      <header className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <Logo />
        <Link href="/alerts" aria-label={alerts.length > 0 ? `미확인 알림 ${alerts.length}개 확인하기` : "알림 확인하기"} className="relative ml-auto flex min-h-12 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-line px-2.5 text-[16px] font-bold text-cocoa">
          <span aria-hidden="true" className="relative mr-1 inline-flex h-7 w-7 shrink-0 items-center justify-center">
            <IconBell className="h-6 w-6" />
            {alerts.length > 0 && (
              <span data-notification-badge className="absolute -top-1.5 -right-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[12px] leading-none font-bold text-white ring-2 ring-paper">
                {alerts.length > 99 ? "99+" : alerts.length}
              </span>
            )}
          </span>
          <span aria-hidden="true">알림{alerts.length > 0 ? ` ${alerts.length}개` : ""}</span>
        </Link>
      </header>
      <p className="mt-5 text-[16px] text-muted">{fmtDateLong(today)}</p>
      <h1 className="mt-1 text-[28px] leading-tight font-extrabold tracking-tight text-cocoa">{withWa(relation)} 나누는 오늘의 안부</h1>
      {away ? <p className="mt-2 flex items-center gap-2 text-[17px] font-bold text-sky-deep"><IconSuitcase aria-hidden className="h-5 w-5" />{Number(away.endDate.slice(5, 7))}월 {Number(away.endDate.slice(8))}일까지 외출 중이에요</p> : null}

      {top && copy ? (
        <section className={`mt-4 rounded-[1.35rem] p-4 ${ALERT_TONE[top.type]}`} role="alert">
          <h2 className="text-[18px] font-bold text-cocoa">{copy.title}</h2>
          <p className="mt-1 text-[16px] leading-relaxed text-cocoa">{copy.body}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => void actions.ackAlert(top.id)} className="min-h-12 rounded-full bg-cocoa px-4 text-[16px] font-bold text-paper">
              확인했어요
            </button>
            <AlertShortcut type={top.type} relation={relation} phone={view.senior.phone} />
          </div>
        </section>
      ) : null}

      <section aria-label="끼니 소식과 가족 연락" className="mt-4 min-w-0 rounded-[1.5rem] border border-line bg-paper px-3 pt-5 pb-4">
        <HomeMealWeek view={view} now={now} />
        {!callInAlert && (
          <div className="mt-3">
            {view.senior.phone ? (
              <a href={`tel:${view.senior.phone.replace(/(?!^\+)\D/g, "")}`} className={buttonClass("dark", "min-h-14 text-lg")}>
                <IconPhone aria-hidden className="h-5 w-5" />{relation}께 전화하기
                <span className="sr-only"> · 등록한 가구 대표자 한 분에게 연결돼요.</span>
              </a>
            ) : (
              <Link href={view.seniorConsent ? "/settings/#settings-senior-phone" : "/settings/#device"} className={buttonClass("dark", "min-h-14 text-lg")}>
                <IconPhone aria-hidden className="h-5 w-5" />{relation} 연락처 등록하기
              </Link>
            )}
          </div>
        )}
        <Link href="/records" className="mt-2 flex min-h-12 items-center justify-between rounded-lg px-1 text-[17px] font-bold text-cocoa">
          <span className="inline-flex items-center gap-2"><IconClock aria-hidden className="h-5 w-5" />식사 기록 보기</span><IconArrowRight aria-hidden className="h-5 w-5" />
        </Link>
      </section>

      <SmartThingsPatHomeBanner />

      <ImpactConnectionLinks compact />
    </main>
  );
}
