/**
 * [EN] Strict validation and chronological merge helpers for SmartThings graph-capture cooking samples.
 *      Rejects raw electrical meter fields (W, Wh, kWh, V, A) and preserves live cli-sync records.
 * [KR] SmartThings 그래프 캡처 취사 판독 샘플의 엄격 검증 및 시간순 병합 유틸리티입니다.
 *      원시 전력·전압·전류 필드를 즉시 차단하고 기존 실시간 cli-sync 기록을 보존합니다.
 */
import { ApiError } from './security.mjs';
import { buildPilotLedger } from './pilot-ledger.mjs';

export const ALLOWED_KINDS = new Set(['recognized', 'virtual', 'unknown']);
export const FORBIDDEN_RAW_KEYS = ['watts', 'power', 'kwh', 'energy', 'rawWatts', 'voltage', 'current'];
export const MAX_LABEL_LENGTH = 80;
export const MAX_HISTORY_ENTRIES = 180;

const FORBIDDEN_RAW_KEY_SET = new Set(FORBIDDEN_RAW_KEYS.map((key) => key.toLowerCase()));
const MAX_CAPTURE_ENTRIES = 24;
const DEFAULT_CAPTURE_LABEL = '스마트 플러그';

const minuteBucket = (item) => Math.floor((item.measuredAt ?? item.checkedAt) / 60_000);
const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isValidTimestamp = (value, nowMs) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= nowMs + 60_000;

/**
 * [EN] Throws 400 raw_meter_forbidden if an object contains any raw power/energy/electrical property.
 * [KR] 객체에 원시 전력·전력량·전압·전류 키가 하나라도 포함되면 400 raw_meter_forbidden 오류를 발생시킵니다.
 */
export function assertNoRawMeterKeys(obj) {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_RAW_KEY_SET.has(key.toLowerCase())) throw new ApiError(400, 'raw_meter_forbidden');
  }
}

/**
 * [EN] Validates and normalizes a graph-capture request body into threshold-only history entries.
 * [KR] 그래프 캡처 요청 본문을 검증하고 원시 전력값이 없는 판독 이력 배열로 정규화합니다.
 */
export function sanitizeCapturePayload(body, nowMs) {
  if (!isPlainObject(body)) throw new ApiError(400, 'invalid_capture');
  assertNoRawMeterKeys(body);
  if (!Array.isArray(body.entries) || body.entries.length < 1 || body.entries.length > MAX_CAPTURE_ENTRIES) {
    throw new ApiError(400, 'invalid_capture');
  }
  let deviceLabel = '';
  if (body.deviceLabel !== undefined && body.deviceLabel !== null) {
    if (typeof body.deviceLabel !== 'string') throw new ApiError(400, 'invalid_capture');
    deviceLabel = body.deviceLabel.trim().slice(0, MAX_LABEL_LENGTH);
  }
  let deviceKind = 'recognized';
  if (body.deviceKind !== undefined && body.deviceKind !== null && body.deviceKind !== '') {
    if (typeof body.deviceKind !== 'string' || !ALLOWED_KINDS.has(body.deviceKind)) throw new ApiError(400, 'invalid_capture');
    deviceKind = body.deviceKind;
  }
  const entries = body.entries.map((entry) => {
    if (!isPlainObject(entry)) throw new ApiError(400, 'invalid_capture');
    assertNoRawMeterKeys(entry);
    for (const key of Object.keys(entry)) {
      if (key !== 'measuredAt' && key !== 'cooking') throw new ApiError(400, 'invalid_capture');
    }
    if (!isValidTimestamp(entry.measuredAt, nowMs) || typeof entry.cooking !== 'boolean') {
      throw new ApiError(400, 'invalid_capture');
    }
    return { measuredAt: entry.measuredAt, checkedAt: nowMs, cooking: entry.cooking, hasPowerData: true, source: 'graph-capture' };
  });
  return { deviceLabel, deviceKind, entries };
}

/**
 * [EN] Merges graph-capture samples chronologically without clobbering live cli-sync entries.
 * [KR] 기존 실시간 cli-sync 기록을 훼손하지 않으면서 그래프 캡처 샘플을 시간순(최대 180건)으로 병합합니다.
 */
export function mergePilotCaptureHistory(existingHistory, captureEntries, appendFn) {
  let merged = Array.isArray(existingHistory)
    ? existingHistory.filter((item) => item && typeof item.checkedAt === 'number')
    : [];
  for (const entry of captureEntries) {
    const targetBucket = minuteBucket(entry);
    const sameBucket = merged.find((item) => minuteBucket(item) === targetBucket);
    if (sameBucket && sameBucket.source === 'cli-sync') {
      const preserved = entry.cooking === true && sameBucket.cooking !== true ? { ...sameBucket, cooking: true } : sameBucket;
      merged = appendFn(merged, preserved);
    } else {
      merged = appendFn(merged, entry);
    }
  }
  return merged;
}

/**
 * [EN] Builds the updated pilot record after capture merge, keeping any existing live signal for the same device.
 * [KR] 캡처 이력을 병합한 파일럿 레코드를 생성하며, 동일 기기의 기존 실시간 신호가 있으면 그대로 유지합니다.
 */
export function buildMergedCaptureRecord(prevData, { deviceLabel, deviceKind, entries, nowMs }, appendFn) {
  const prevSignal = prevData
    ? ('signal' in prevData ? prevData.signal : Object.fromEntries(Object.entries(prevData).filter(([k]) => k !== 'history' && k !== 'cookEvents' && k !== 'observedDays')))
    : null;
  const prevHistory = Array.isArray(prevData?.history) ? prevData.history : prevSignal ? [prevSignal] : [];
  const sameDevice = Boolean(prevSignal && (!deviceLabel || prevSignal.deviceLabel === deviceLabel));
  const combinedForLedger = [...(sameDevice ? prevHistory : []), ...entries];
  const ledger = buildPilotLedger(prevData, sameDevice, combinedForLedger, nowMs);
  const history = mergePilotCaptureHistory(sameDevice ? prevHistory : [], entries, appendFn);
  if (sameDevice) return { signal: prevSignal, history, ...ledger };
  const latest = history[history.length - 1];
  return {
    signal: {
      deviceLabel: deviceLabel || DEFAULT_CAPTURE_LABEL, deviceKind: deviceKind || 'recognized',
      cooking: latest.cooking, measuredAt: latest.measuredAt, checkedAt: latest.checkedAt ?? nowMs,
      hasPowerData: true, source: 'graph-capture',
    },
    history,
    ...ledger,
  };
}
