"use client";

/**
 * [EN] Client store tracking acknowledged live pilot alert IDs (missed_meals, fasting, emergency, offline).
 * [KR] 실서비스 파일럿 알림(연속 결식·공복·위험·기기 미수신)의 '확인했어요' 상태를 저장하는 스토어입니다.
 */
import { useSyncExternalStore } from "react";

const STORAGE_KEY = "bapmutna.pilot.acked.v1";
const listeners = new Set<() => void>();
let cacheRaw = "";
let cacheMap: Record<string, string> = {};
const EMPTY_MAP: Record<string, string> = {};

function readMap(): Record<string, string> {
  if (typeof window === "undefined") return EMPTY_MAP;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY) || "";
    if (raw === cacheRaw) return cacheMap;
    cacheRaw = raw;
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    cacheMap = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, string>) : {};
    return cacheMap;
  } catch {
    return EMPTY_MAP;
  }
}

function writeMap(next: Record<string, string>) {
  const entries = Object.entries(next).slice(-120);
  const trimmed = Object.fromEntries(entries);
  cacheMap = trimmed;
  cacheRaw = JSON.stringify(trimmed);
  try { window.localStorage.setItem(STORAGE_KEY, cacheRaw); } catch { /* ignore storage quota */ }
  listeners.forEach((cb) => cb());
}

/**
 * [EN] Marks one or more live pilot alert IDs as acknowledged with the current ISO timestamp.
 * [KR] 하나 이상의 실서비스 파일럿 알림 ID를 현재 시각으로 확인 완료 처리합니다.
 */
export function ackPilotAlerts(ids: string[]) {
  if (ids.length === 0) return;
  const nowIso = new Date().toISOString();
  const next = { ...readMap() };
  for (const id of ids) if (id.startsWith("pilot:")) next[id] = nowIso;
  writeMap(next);
}

/**
 * [EN] Subscribes React components to acknowledged live pilot alert IDs.
 * [KR] 확인 처리된 실서비스 파일럿 알림 맵을 React 컴포넌트에서 구독합니다.
 */
export function useAckedPilotAlerts(): Record<string, string> {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    readMap,
    () => EMPTY_MAP,
  );
}
