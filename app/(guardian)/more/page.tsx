"use client";

import Link from "next/link";
import { ShareApp } from "@/components/ShareApp";
import { ImpactConnectionLinks } from "@/components/ImpactConnectionLinks";
import { Logo, Mascot } from "@/components/Mascot";
import { IconArrowRight, IconBell, IconChart, IconSettings } from "@/components/icons";

/**
 * [EN] Renders the guardian More menu with direct walking, alerts, report, and settings links.
 * [KR] 보호자 더보기 화면의 산책·알림·리포트·설정 이동 메뉴와 공유 영역을 렌더링합니다.
 */
export default function MorePage() {
  return <main className="flex flex-1 flex-col px-6 py-6">
    <Logo />
    <h1 className="mt-7 text-[30px] font-extrabold text-cocoa">더보기</h1>
    <div className="mt-6 overflow-hidden rounded-[1.75rem] border border-line">
      {[
        { href: "/walking/steps?from=guardian", label: "워밍이의 산책", Icon: IconChart },
        { href: "/alerts", label: "받은 알림", Icon: IconBell },
        { href: "/report", label: "패턴 리포트", Icon: IconChart },
        { href: "/settings", label: "생활 알림 설정", Icon: IconSettings },
      ].map(({ href, label, Icon }) => <Link key={href} href={href} className="flex min-h-16 items-center gap-4 border-b border-line px-5 py-4 last:border-0 hover:bg-butter-soft">
        <Icon aria-hidden className="h-6 w-6 shrink-0 text-cocoa" />
        <strong className="flex-1 text-[18px] text-cocoa">{label}</strong>
        <IconArrowRight className="h-5 w-5 shrink-0 text-muted" />
      </Link>)}
    </div>
    <ImpactConnectionLinks />
    <ShareApp />
    <Mascot className="mx-auto mt-auto h-32 w-32 pt-6" />
  </main>;
}
