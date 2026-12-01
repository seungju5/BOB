"use client";

/**
 * [EN] View component for verifying personal SmartThings PAT power reception locally.
 *      Renders only on localhost/127.0.0.1 and delegates all logic to usePatBridgeController.
 * [KR] 로컬 환경(localhost)에서 개인 SmartThings 일회성 토큰(PAT)으로 전력 데이터 수신을
 *      실시간 검증하는 View 컴포넌트입니다. 비즈니스 로직은 컨트롤러 훅에 위임합니다.
 */
import { useId } from "react";
import { Button, ButtonLink } from "@/components/ui";
import { MeterReadings } from "@/components/MeterReadings";
import { formatDeviceTime } from "@/lib/smartthings/presentation";
import { usePatBridgeController } from "@/lib/smartthings/usePatBridgeController";

const kindLabel = {
  recognized: "실물 전력 플러그",
  virtual: "가상 기기 · 테스트용",
  unknown: "종류 미확인 기기",
} as const;

export function SmartThingsPatLocalCard() {
  const inputId = useId();
  const {
    isLocal, health, tokenInput, setTokenInput, devices, selectedId, selectedComponentId,
    statusResult, autoPoll, setAutoPoll, busy, error, checkHealth, loadDevices, inspectDevice,
    clearMemory,
  } = usePatBridgeController();

  if (!isLocal) return null;

  const canQuery = Boolean(health) && (health?.hasEnvToken || tokenInput.trim().length > 0);

  return (
    <section
      className="rounded-2xl border-2 border-dashed border-cocoa/35 bg-paper p-5"
      aria-label="로컬 SmartThings 일회성 토큰(PAT) API 연동 테스트"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="rounded-full bg-butter px-3 py-1 text-[13px] font-bold text-cocoa">
          로컬 PAT API 검증 모드
        </span>
        <button
          type="button"
          className="text-[14px] font-semibold text-muted underline"
          disabled={busy !== null}
          onClick={() => void checkHealth()}
        >
          브릿지 상태 다시 확인
        </button>
      </div>

      <h2 className="mt-3 text-[20px] font-bold text-cocoa">
        내 SmartThings 일회성 토큰으로 전력 데이터 수신 확인
      </h2>
      <p className="mt-1 text-[15px] leading-relaxed text-muted">
        로컬 브릿지(127.0.0.1:8787)를 통해 내 SmartThings 계정의 전력 측정 플러그를 직접 조회합니다.
        토큰과 원시 전력값(W)은 저장하지 않고, 평소 보온 대비 상대 취사 패턴 판정과 측정 시각만 화면에 표시합니다.
      </p>

      <div className="mt-3 rounded-xl bg-butter-soft p-3 text-[15px] text-cocoa">
        {health ? (
          <p role="status">
            브릿지 연결됨 · 취사 기준 {health.criteria.cookMinWatts}W ·{" "}
            {health.hasEnvToken ? ".env.local 토큰 감지됨" : "아래에 24시간 PAT를 입력해 주세요"}
          </p>
        ) : (
          <p role="status">
            브릿지 미연결 · 터미널에서 <code className="font-mono font-bold">npm run dev:pat</code> 을
            실행해 주세요.
          </p>
        )}
      </div>

      <div className="mt-4">
        <label htmlFor={inputId} className="block text-[15px] font-bold text-cocoa">
          SmartThings 24시간 일회성 토큰 (선택 · .env.local 미설정 시 입력)
        </label>
        <input
          id={inputId}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={tokenInput}
          disabled={busy !== null}
          onChange={(e) => setTokenInput(e.target.value)}
          placeholder={
            health?.hasEnvToken
              ? ".env.local 토큰 사용 중 (다른 토큰을 쓸 때만 입력)"
              : "발급받은 24시간 PAT 붙여넣기 (화면 마스킹 · 미저장)"
          }
          className="mt-1.5 min-h-12 w-full rounded-xl border border-line bg-white px-3.5 text-[15px] text-cocoa"
        />
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" disabled={!canQuery || busy !== null} onClick={() => void loadDevices()}>
          {busy === "devices" ? "플러그 목록 조회 중…" : "내 SmartThings 플러그 불러오기"}
        </Button>
        {(tokenInput || devices || statusResult) && (
          <Button type="button" variant="outline" disabled={busy !== null} onClick={clearMemory}>
            메모리에서 토큰·결과 지우기
          </Button>
        )}
      </div>

      {error && (
        <p role="alert" className="mt-3 text-[15px] font-semibold text-blush-deep">
          {error}
        </p>
      )}

      {devices && (
        <div className="mt-4 space-y-2 border-t border-line pt-4">
          <p className="text-[16px] font-bold text-cocoa">
            전력 측정(powerMeter) 플러그 {devices.length}대
          </p>
          {devices.length === 0 ? (
            <p role="status" className="text-[15px] text-muted">
              전력을 측정할 수 있는 플러그가 조회되지 않았어요. SmartThings 앱 등록 및 PAT 권한(r:devices:*)을
              확인해 주세요.
            </p>
          ) : (
            devices.map((item) => {
              const meta = item.deviceType
                ? `${kindLabel[item.deviceKind]} · ${item.deviceType}`
                : kindLabel[item.deviceKind];
              const channels = item.meterComponents ?? [];
              if (channels.length > 1) {
                return (
                  <div key={item.id} className="rounded-xl border border-line bg-white p-3.5">
                    <p className="break-words text-[16px] font-bold text-cocoa">{item.label}</p>
                    <p className="text-[14px] text-muted">{meta} · 콘센트 채널 {channels.length}개 선택</p>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      {channels.map((compId) => {
                        const active = selectedId === item.id && selectedComponentId === compId;
                        return (
                          <button
                            key={compId}
                            type="button"
                            disabled={busy !== null}
                            aria-pressed={active}
                            onClick={() => void inspectDevice(item.id, compId)}
                            className={`min-h-10 rounded-xl border px-3 py-1.5 text-[14px] font-semibold transition disabled:opacity-50 ${
                              active ? "border-cocoa bg-butter text-cocoa" : "border-line bg-paper text-cocoa"
                            }`}
                          >
                            채널 {compId}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              }
              return (
                <Button
                  key={item.id}
                  type="button"
                  variant={selectedId === item.id ? "soft" : "outline"}
                  disabled={busy !== null}
                  onClick={() => void inspectDevice(item.id)}
                >
                  <span className="break-words">
                    {item.label}
                    <span className="block text-[14px] font-normal text-muted">
                      {meta} · 클릭하여 전력 데이터 수신 확인
                    </span>
                  </span>
                </Button>
              );
            })
          )}
        </div>
      )}

      {statusResult && (
        <div className="mt-4 rounded-xl bg-butter-soft p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[17px] font-bold text-cocoa">{statusResult.device.label}</h3>
            <div className="flex flex-wrap items-center gap-1.5">
              {autoPoll && (
                <span
                  role="status"
                  className="rounded-full bg-butter px-2.5 py-0.5 text-[13px] font-bold text-cocoa"
                >
                  30초 자동 조회 중
                </span>
              )}
              <span className="rounded-full bg-paper px-2.5 py-0.5 text-[13px] font-bold text-cocoa">
                {statusResult.hasPowerData ? "전력 데이터 수신 성공" : "측정 기록 없음"}
              </span>
            </div>
          </div>
          <p className="mt-1 text-[14px] text-muted">
            {kindLabel[statusResult.device.deviceKind]}
            {statusResult.device.deviceType ? ` · ${statusResult.device.deviceType}` : ""}
            {statusResult.device.componentId ? ` · 채널 ${statusResult.device.componentId}` : ""} · API
            조회 시각 {formatDeviceTime(statusResult.checkedAt)} (한국 시간)
          </p>
          <MeterReadings
            reading={statusResult.reading}
            energy={statusResult.energy}
            checkedAt={statusResult.checkedAt}
            physicalPlug={statusResult.device.deviceKind === "recognized"}
          />
          <div className="mt-3 flex flex-col gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void inspectDevice(statusResult.device.id, statusResult.device.componentId)}
            >
              {busy === "status" ? "다시 조회하는 중…" : "전력 상태 다시 조회하기"}
            </Button>
            <Button
              type="button"
              variant={autoPoll ? "dark" : "outline"}
              aria-pressed={autoPoll}
              onClick={() => setAutoPoll((prev) => !prev)}
            >
              {autoPoll ? "30초 자동 조회 끄기" : "30초 자동 조회 켜기"}
            </Button>
            <ButtonLink href="/home/" variant="primary">
              홈 화면 반영 확인하기
            </ButtonLink>
          </div>
        </div>
      )}
    </section>
  );
}
