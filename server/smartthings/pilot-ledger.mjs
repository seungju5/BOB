/**
 * [EN] Permanent threshold-only ledger for confirmed cooking events and observed KST dates.
 *      Separates long-term meal evidence (35-day retention) from the bounded 180-entry raw poll buffer
 *      so standby/keep-warm polls never evict past confirmed meals. Strictly contains zero raw watts.
 * [KR] 확정 취사 시각과 관측 일자(KST)를 35일간 영구 보존하는 원시 전력값 없는 원장 모듈입니다.
 *      최근 180건 실시간 폴링 버퍼와 장기 식사 기록을 분리해 보온·대기 폴링으로 과거 식사가 지워지지 않게 합니다.
 */
import { continuesCookRun } from './cooking-signal.mjs';

export const LEDGER_RETENTION_DAYS = 35;
export const MAX_COOK_EVENTS = 300;
export const MAX_OBSERVED_DAYS = 35;
export const MIN_CONSECUTIVE_COOK_SAMPLES = 2;
export const MAX_PULSE_GAP_MS = 6 * 60_000;
export const COOK_MERGE_GAP_MINUTES = 10;
export const MIN_OBSERVED_DAY_SAMPLES = 6;

const ALLOWED_SOURCES = new Set(['cli-sync', 'pat', 'graph-capture']);
const KST_OFFSET_MS = 9 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * [EN] Formats a UTC epoch timestamp as a KST calendar date string (YYYY-MM-DD).
 * [KR] UTC 밀리초 타임스탬프를 한국 시간(KST) 날짜 문자열(YYYY-MM-DD)로 변환합니다.
 */
export function kstDateOf(ms) {
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * [EN] Sanitizes a persisted cookEvents array into validated `{ at, source }` items.
 * [KR] 저장된 cookEvents 배열을 검증된 `{ at, source }` 형식으로 정규화합니다.
 */
export function normalizeCookEvents(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const at = item.at;
    const source = typeof item.source === 'string' && ALLOWED_SOURCES.has(item.source) ? item.source : 'cli-sync';
    if (typeof at === 'number' && Number.isSafeInteger(at) && at > 0) out.push({ at, source });
  }
  return out;
}

/**
 * [EN] Sanitizes a persisted observedDays array into valid YYYY-MM-DD date strings.
 * [KR] 저장된 observedDays 배열에서 유효한 YYYY-MM-DD 날짜 문자열만 추립니다.
 */
export function normalizeObservedDays(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((d) => typeof d === 'string' && DATE_RE.test(d));
}

/**
 * [EN] Extracts confirmed cooking starts from a poll/capture history array before buffer trimming.
 *      Graph-capture `cooking === true` confirms immediately; live polls require >=2 consecutive
 *      samples spaced <= 6 minutes to filter single keep-warm pulses.
 * [KR] 버퍼 절단 전의 이력에서 확정 취사 시작 시각을 추출합니다.
 *      그래프 캡처는 즉시 확정하고, 실시간 폴링은 6분 이내 연속 2회 이상일 때만 보온 피크를 제외해 확정합니다.
 */
export function extractConfirmedCookEvents(history) {
  const sorted = (Array.isArray(history) ? history : [])
    .filter((i) => i && typeof (i.measuredAt ?? i.checkedAt) === 'number')
    .map((entry) => ({ entry, at: entry.measuredAt ?? entry.checkedAt }))
    .sort((a, b) => a.at - b.at);

  const confirmedLive = new Set();
  let run = [];
  let prevLiveAt = null;
  const flush = () => {
    if (run.length >= MIN_CONSECUTIVE_COOK_SAMPLES) for (const idx of run) confirmedLive.add(idx);
    run = [];
  };
  for (let i = 0; i < sorted.length; i++) {
    const { entry, at } = sorted[i];
    if (entry.source === 'graph-capture') continue;
    if (entry.cooking !== true) { flush(); prevLiveAt = at; continue; }
    if (run.length > 0 && prevLiveAt !== null && at - prevLiveAt > MAX_PULSE_GAP_MS) flush();
    run.push(i);
    prevLiveAt = at;
  }
  flush();

  const events = [];
  let lastCookAt = null;
  for (let i = 0; i < sorted.length; i++) {
    const { entry, at } = sorted[i];
    const isConfirmed = (entry.source === 'graph-capture' && entry.cooking === true) || confirmedLive.has(i);
    if (!isConfirmed) continue;
    if (!continuesCookRun(at, lastCookAt, COOK_MERGE_GAP_MINUTES)) {
      const source = ALLOWED_SOURCES.has(entry.source) ? entry.source : 'cli-sync';
      events.push({ at, source });
    }
    lastCookAt = at;
  }
  return events;
}

/**
 * [EN] Merges existing and newly confirmed cook events with 10-minute deduplication and 35-day retention.
 * [KR] 기존·신규 확정 취사 이벤트를 10분 병합 간격으로 중복 제거하고 최근 35일치만 안전하게 보존합니다.
 */
export function mergeCookEvents(existing, incoming, nowMs) {
  const cutoffMs = nowMs - LEDGER_RETENTION_DAYS * DAY_MS;
  const combined = [...normalizeCookEvents(existing), ...normalizeCookEvents(incoming)]
    .filter((e) => e.at >= cutoffMs && e.at <= nowMs + 60_000)
    .sort((a, b) => a.at - b.at);

  const merged = [];
  for (const ev of combined) {
    const prev = merged[merged.length - 1];
    if (prev && continuesCookRun(ev.at, prev.at, COOK_MERGE_GAP_MINUTES)) {
      if (prev.source !== 'cli-sync' && ev.source === 'cli-sync') prev.source = 'cli-sync';
      continue;
    }
    merged.push({ at: ev.at, source: ev.source });
  }
  return merged.slice(-MAX_COOK_EVENTS);
}

/**
 * [EN] Computes the 35-day set of KST dates that have >=6 observations or >=1 confirmed cook event.
 * [KR] 최근 35일 이내에 6건 이상 관측되었거나 확정 취사가 1건 이상 있는 KST 날짜 목록을 유지합니다.
 */
export function mergeObservedDays(existingDays, history, cookEvents, nowMs) {
  const minDate = kstDateOf(nowMs - LEDGER_RETENTION_DAYS * DAY_MS);
  const maxDate = kstDateOf(nowMs + 60_000);
  const counts = new Map();
  for (const item of Array.isArray(history) ? history : []) {
    const ts = item?.measuredAt ?? item?.checkedAt;
    if (typeof ts === 'number' && Number.isSafeInteger(ts) && ts > 0) {
      const d = kstDateOf(ts);
      counts.set(d, (counts.get(d) ?? 0) + 1);
    }
  }
  const daySet = new Set(normalizeObservedDays(existingDays));
  for (const [d, count] of counts) if (count >= MIN_OBSERVED_DAY_SAMPLES) daySet.add(d);
  for (const ev of normalizeCookEvents(cookEvents)) daySet.add(kstDateOf(ev.at));
  return Array.from(daySet)
    .filter((d) => d >= minDate && d <= maxDate)
    .sort()
    .slice(-MAX_OBSERVED_DAYS);
}

/**
 * [EN] Computes updated permanent ledger fields (`cookEvents`, `observedDays`) from prior doc + new history.
 * [KR] 이전 저장 문서와 새 이력을 합쳐 영구 원장 필드(`cookEvents`, `observedDays`)를 계산합니다.
 */
export function buildPilotLedger(prevData, sameDevice, untrimmedHistory, nowMs) {
  const prevEvents = sameDevice ? prevData?.cookEvents : [];
  const prevDays = sameDevice ? prevData?.observedDays : [];
  const cookEvents = mergeCookEvents(prevEvents, extractConfirmedCookEvents(untrimmedHistory), nowMs);
  const observedDays = mergeObservedDays(prevDays, untrimmedHistory, cookEvents, nowMs);
  return { cookEvents, observedDays };
}
