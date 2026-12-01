/**
 * [EN] Automatic 3-layer SmartThings backend history extractor (zero raw watts/Wh persisted):
 *      1) powerMeter.power (W) instantaneous threshold readings
 *      2) powerConsumptionReport.powerConsumption interval energy/power reports
 *      3) energyMeter.energy (Wh/kWh) cumulative delta reconstruction (equivalent to 24h energy bars)
 * [KR] SmartThings 백엔드 3중 자동 과거 이력 추출 모듈입니다 (원시 W/Wh/kWh 즉시 제거):
 *      1) powerMeter(W) 순간 전력 이력  2) powerConsumptionReport 구간 전력·전력량 리포트
 *      3) energyMeter(Wh/kWh) 누적 차분 기반 자동 구간 취사 복원(앱 24시간 전력량 막대와 동일 원리)
 */
import { computeRelativeCookThreshold, isCookingPower } from './cooking-signal.mjs';
import { extractConfirmedCookEvents, kstDateOf } from './pilot-ledger.mjs';
import { ApiError } from './security.mjs';

export const MAX_HISTORY_EXTRACTED = 1600;
const FUTURE_SKEW_MS = 60_000;
const MIN_ENERGY_GAP_MS = 5 * 60_000;
const MAX_ENERGY_GAP_MS = 2 * 60 * 60_000;
const HOURLY_COOK_WINDOW_MS = 65 * 60_000;
const MIN_ENERGY_COOK_WH = 200;
const MIN_ENERGY_COOK_AVG_WATTS = 350;
const MAX_SANE_AVG_WATTS = 10_000;

function parseHistoryTimestamp(item) {
  if (typeof item.epoch === 'number' && Number.isSafeInteger(item.epoch) && item.epoch > 0) return item.epoch;
  if (typeof item.time === 'string' && item.time.trim()) {
    const parsed = Date.parse(item.time);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function parseNonNegativeNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? raw : null;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw.trim());
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function matchesComponent(item, componentId) {
  const itemComp = typeof item.component === 'string' ? item.component.trim() : '';
  return !itemComp || !componentId || itemComp === componentId;
}

function validPowerHistoryItems(rawItems, { componentId = 'main', nowMs = Date.now() } = {}) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) return [];
  const maxMs = (typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()) + FUTURE_SKEW_MS;
  const matched = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (item.capability !== 'powerMeter' && item.attribute !== 'power') continue;
    if (!matchesComponent(item, componentId)) continue;
    const watts = parseNonNegativeNumber(item.value);
    if (watts === null) continue;
    if (item.unit !== undefined && item.unit !== null && item.unit !== '' && item.unit !== 'W') continue;
    const measuredAt = parseHistoryTimestamp(item);
    if (measuredAt === null || measuredAt <= 0 || measuredAt > maxMs) continue;
    matched.push({ watts, measuredAt });
  }
  return matched;
}

function isEnergyIntervalCook(deltaWh, durationMs) {
  if (!Number.isFinite(deltaWh) || deltaWh < 0 || durationMs < MIN_ENERGY_GAP_MS || durationMs > MAX_ENERGY_GAP_MS) return null;
  const avgWatts = deltaWh / (durationMs / 3_600_000);
  if (!Number.isFinite(avgWatts) || avgWatts > MAX_SANE_AVG_WATTS) return null;
  return (deltaWh >= MIN_ENERGY_COOK_WH && durationMs <= HOURLY_COOK_WINDOW_MS) ||
    (avgWatts >= MIN_ENERGY_COOK_AVG_WATTS && durationMs >= 10 * 60_000);
}

/**
 * [EN] Reconstructs threshold-only cooking intervals from SmartThings energyMeter (Wh/kWh) and
 *      powerConsumptionReport history items strictly in memory, dropping all raw energy values.
 * [KR] SmartThings energyMeter(Wh/kWh) 누적 차분과 powerConsumptionReport 구간 리포트를 메모리에서만
 *      계산해 취사 구간(boolean)으로 복원하고 원시 전력량 값은 즉시 폐기합니다.
 */
function extractEnergyIntervalEntries(rawItems, { componentId = 'main', nowMs = Date.now(), threshold } = {}) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) return [];
  const maxMs = (typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()) + FUTURE_SKEW_MS;
  const entries = [];
  const cumulativeWh = [];

  for (const item of rawItems) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (!matchesComponent(item, componentId)) continue;
    const measuredAt = parseHistoryTimestamp(item);
    if (measuredAt === null || measuredAt <= 0 || measuredAt > maxMs) continue;

    if (item.capability === 'powerConsumptionReport' || item.attribute === 'powerConsumption') {
      let report = item.value;
      if (typeof report === 'string') { try { report = JSON.parse(report); } catch { report = null; } }
      if (!report || typeof report !== 'object' || Array.isArray(report)) continue;
      const reportWatts = parseNonNegativeNumber(report.power);
      const deltaWh = parseNonNegativeNumber(report.deltaEnergy);
      const startMs = typeof report.start === 'string' ? Date.parse(report.start) : Number.NaN;
      const endMs = typeof report.end === 'string' ? Date.parse(report.end) : measuredAt;
      const durationMs = Number.isFinite(startMs) && Number.isFinite(endMs) ? endMs - startMs : Number.NaN;
      const intervalCook = deltaWh !== null ? isEnergyIntervalCook(deltaWh, durationMs) : null;
      if (intervalCook !== null) {
        entries.push({ measuredAt, checkedAt: measuredAt, cooking: intervalCook, hasPowerData: true, source: 'pat-energy' });
      } else if (reportWatts !== null) {
        entries.push({ measuredAt, checkedAt: measuredAt, cooking: isCookingPower(reportWatts, threshold), hasPowerData: true, source: 'pat' });
      }
      continue;
    }

    if (item.capability === 'energyMeter' || item.attribute === 'energy') {
      const val = parseNonNegativeNumber(item.value);
      if (val === null) continue;
      const wh = item.unit === 'kWh' ? val * 1000 : item.unit === 'Wh' ? val : null;
      if (wh !== null) cumulativeWh.push({ measuredAt, wh });
    }
  }

  cumulativeWh.sort((a, b) => a.measuredAt - b.measuredAt);
  for (let i = 1; i < cumulativeWh.length; i++) {
    const prev = cumulativeWh[i - 1], curr = cumulativeWh[i];
    const dt = curr.measuredAt - prev.measuredAt;
    const deltaWh = curr.wh - prev.wh;
    const cooking = isEnergyIntervalCook(deltaWh, dt);
    if (cooking !== null) {
      entries.push({ measuredAt: curr.measuredAt, checkedAt: curr.measuredAt, cooking, hasPowerData: true, source: 'pat-energy' });
    }
  }
  return entries;
}

/**
 * [EN] Collects ephemeral numeric watt values from SmartThings history for in-memory relative threshold calculation.
 * [KR] 상대 임계치 계산을 위해 메모리에서만 사용하는 임시 전력(W) 배열을 이력에서 수집합니다.
 */
export function collectPatPowerWatts(rawItems, opts = {}) {
  return validPowerHistoryItems(rawItems, opts).map((item) => item.watts);
}

/**
 * [EN] Extracts threshold-only cooking entries from powerMeter, powerConsumptionReport, and energyMeter history.
 * [KR] powerMeter·powerConsumptionReport·energyMeter 이력을 통합 분석해 원시 W/Wh가 없는 판독 이력을 반환합니다.
 */
export function extractPatPowerHistoryEntries(
  rawItems,
  { componentId = 'main', nowMs = Date.now(), source = 'pat', threshold } = {},
) {
  const powerItems = validPowerHistoryItems(rawItems, { componentId, nowMs });
  const activeThreshold =
    typeof threshold === 'number' && Number.isFinite(threshold)
      ? threshold
      : computeRelativeCookThreshold(powerItems.map((item) => item.watts)).thresholdWatts;
  const powerEntries = powerItems.map(({ watts, measuredAt }) => ({
    measuredAt, checkedAt: measuredAt, cooking: isCookingPower(watts, activeThreshold), hasPowerData: true, source,
  }));
  const energyEntries = extractEnergyIntervalEntries(rawItems, { componentId, nowMs, threshold: activeThreshold });
  return [...powerEntries, ...energyEntries].sort((a, b) => a.measuredAt - b.measuredAt).slice(-MAX_HISTORY_EXTRACTED);
}

/**
 * [EN] Fetches SmartThings device history with one fallback without locationId on 403 and returns diagnostic status.
 * [KR] SmartThings 과거 이력을 조회하고(403 시 locationId 제외 1회 재시도) 원시 배열과 진단 상태 코드를 반환합니다.
 */
export async function fetchPatHistoryRaw(
  smartthings, pat, deviceId, { locationId = '', limit = 200, maxPages = 8 } = {},
) {
  if (typeof smartthings?.history !== 'function') return { rawHistory: [], fetchStatus: 'unavailable' };
  const cleanLoc = typeof locationId === 'string' ? locationId.trim() : '';
  try {
    const rawHistory = await smartthings.history(pat, deviceId, { locationId: cleanLoc, limit, maxPages });
    return { rawHistory: Array.isArray(rawHistory) ? rawHistory : [], fetchStatus: 'ok' };
  } catch (err) {
    const isPerm = err instanceof ApiError && err.code === 'permission_required';
    if (isPerm && cleanLoc) {
      try {
        const rawHistory = await smartthings.history(pat, deviceId, { locationId: '', limit, maxPages });
        return { rawHistory: Array.isArray(rawHistory) ? rawHistory : [], fetchStatus: 'ok' };
      } catch (retryErr) {
        const retryPerm = retryErr instanceof ApiError && retryErr.code === 'permission_required';
        return { rawHistory: [], fetchStatus: retryPerm ? 'permission_required' : 'unavailable' };
      }
    }
    return { rawHistory: [], fetchStatus: isPerm ? 'permission_required' : 'unavailable' };
  }
}

/**
 * [EN] Summarizes threshold-only backfill status, confirmed cook count, and covered KST dates (zero raw watts).
 * [KR] 원시 전력값이 없는 과거 이력 보강 결과(상태·확정 취사 건수·관측 KST 날짜 목록)를 요약합니다.
 */
export function summarizePatBackfill(fetchStatus, entries) {
  if (fetchStatus !== 'ok') return { historyStatus: fetchStatus, backfilledCookCount: 0, backfilledDays: [] };
  if (!Array.isArray(entries) || entries.length === 0) return { historyStatus: 'empty', backfilledCookCount: 0, backfilledDays: [] };
  const backfilledCookCount = extractConfirmedCookEvents(entries).length;
  const backfilledDays = Array.from(new Set(entries.map((entry) => kstDateOf(entry.measuredAt)))).sort();
  return { historyStatus: 'ok', backfilledCookCount, backfilledDays };
}
