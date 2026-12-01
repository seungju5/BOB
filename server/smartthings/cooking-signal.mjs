/**
 * [EN] Evaluates cooking state from SmartThings plug power readings using either an explicit
 *      or household-relative threshold (baseline keep-warm median + surge delta/multiplier).
 *      All raw wattage values remain strictly ephemeral in memory and are never persisted.
 * [KR] SmartThings 플러그 전력 측정값으로 취사 상태를 판별합니다. 가정별 평소 보온·대기 기준선
 *      대비 상대적 상승폭과 최소 고출력 구간을 조합해 임계치를 산출하며, 원시 W는 저장하지 않습니다.
 */
import criteria from './power-criteria.json' with { type: 'json' };

export const RELATIVE_COOK_MIN_WATTS = criteria.relativeCookMinWatts ?? 700;
const DEFAULT_BASELINE_WATTS = 60;

/**
 * [EN] Computes an ephemeral household-relative cooking threshold from numeric watt samples.
 * [KR] 가구별 전력 샘플 목록에서 보온·대기 중앙값 기준선과 상대 취사 임계치(메모리 전용)를 계산합니다.
 */
export function computeRelativeCookThreshold(wattSamples, opts = {}) {
  const minWatts = typeof opts.minWatts === 'number' && Number.isFinite(opts.minWatts)
    ? opts.minWatts
    : RELATIVE_COOK_MIN_WATTS;
  const multiplier = typeof opts.multiplier === 'number' && Number.isFinite(opts.multiplier)
    ? opts.multiplier
    : (criteria.relativeRiseMultiplier ?? 3.5);
  const deltaWatts = typeof opts.deltaWatts === 'number' && Number.isFinite(opts.deltaWatts)
    ? opts.deltaWatts
    : (criteria.relativeRiseDeltaWatts ?? 500);

  const valid = Array.isArray(wattSamples)
    ? wattSamples.filter((w) => typeof w === 'number' && Number.isFinite(w) && w >= 0)
    : [];
  const calm = valid.filter((w) => w < minWatts).sort((a, b) => a - b);
  const mid = Math.floor(calm.length / 2);
  const baselineWatts = calm.length === 0
    ? DEFAULT_BASELINE_WATTS
    : calm.length % 2 === 1
      ? calm[mid]
      : (calm[mid - 1] + calm[mid]) / 2;

  const thresholdWatts = Math.max(
    minWatts,
    Math.round(baselineWatts * multiplier),
    Math.round(baselineWatts + deltaWatts),
  );
  return { thresholdWatts, baselineWatts, sampleCount: valid.length };
}

/**
 * [EN] Returns true when a finite watt reading meets or exceeds the active cooking threshold.
 * [KR] 유한한 전력(W) 측정값이 취사 판별 임계치 이상인지 여부를 반환합니다.
 */
export function isCookingPower(watts, threshold = criteria.highWatts) {
  return Number.isFinite(watts) && watts >= threshold;
}

/**
 * [EN] Converts a raw meter observation into a threshold-only boolean signal, dropping all raw watts/kWh.
 * [KR] 원시 전력 관측값을 임계치 판정(boolean)과 시각 정보로만 변환하고 모든 원시 W/kWh를 제거합니다.
 */
export function meterSignal({ reading, energy }, options = {}) {
  const threshold = typeof options?.threshold === 'number' && Number.isFinite(options.threshold)
    ? options.threshold
    : criteria.highWatts;
  return {
    reading: reading && { cooking: isCookingPower(reading.watts, threshold), measuredAt: reading.measuredAt },
    energy: energy && { measuredAt: energy.measuredAt },
  };
}

// Group two actual qualifying observations. No assumption about watts in between.
export function continuesCookRun(time, lastHighTime, mergeGapMinutes = criteria.mergeGapMinutes) {
  return lastHighTime != null && time >= lastHighTime && time - lastHighTime <= mergeGapMinutes * 60000;
}
