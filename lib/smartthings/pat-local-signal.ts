/**
 * [EN] Loopback-only sessionStorage helpers for sanitized SmartThings PAT verification snapshots.
 *      Strictly whitelists threshold-only fields and never persists raw watts, kWh, or PAT tokens.
 * [KR] 루프백(localhost) 전용 SmartThings PAT 검증 스냅샷 저장소 유틸리티입니다.
 *      임계값 판정 필드만 화이트리스트로 허용하며 원시 전력(W), 누적 전력량(kWh), PAT 토큰은 절대 저장하지 않습니다.
 */

export const LOCAL_PAT_SIGNAL_KEY = "bapmunna.local.pat.signal.v1";

export type PatDeviceKind = "recognized" | "virtual" | "unknown";

export interface PatLocalSignalSnapshot {
  deviceLabel: string;
  deviceKind: PatDeviceKind;
  cooking: boolean | null;
  measuredAt: number | null;
  checkedAt: number;
  hasPowerData: boolean;
}

/**
 * [EN] Narrows an unknown value into a plain key-value record.
 * [KR] 알 수 없는 값을 일반 객체(Record)로 안전하게 좁힙니다.
 */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * [EN] Validates whether a value is one of the allowed PatDeviceKind literals.
 * [KR] 값이 허용된 PatDeviceKind 문자열인지 검증합니다.
 */
export function isPatDeviceKind(value: unknown): value is PatDeviceKind {
  return value === "recognized" || value === "virtual" || value === "unknown";
}

/**
 * [EN] Validates whether a value is a positive safe integer timestamp in milliseconds.
 * [KR] 값이 양수 안전 정수(ms 타임스탬프)인지 검증합니다.
 */
export function isPositiveTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/**
 * [EN] Returns true only when the browser is running on a local loopback hostname.
 * [KR] 브라우저가 로컬 루프백 호스트(localhost / 127.0.0.1)일 때만 true를 반환합니다.
 */
export function isLocalLoopbackHost(hostname?: string): boolean {
  const host = hostname ?? (typeof window !== "undefined" ? window.location.hostname : "");
  return host === "localhost" || host === "127.0.0.1";
}

function parseLocalPatSignal(input: unknown): PatLocalSignalSnapshot | null {
  const obj = asRecord(input);
  if (
    !obj ||
    typeof obj.deviceLabel !== "string" ||
    !obj.deviceLabel.trim() ||
    !isPatDeviceKind(obj.deviceKind) ||
    (obj.cooking !== null && typeof obj.cooking !== "boolean") ||
    (obj.measuredAt !== null && !isPositiveTimestamp(obj.measuredAt)) ||
    !isPositiveTimestamp(obj.checkedAt) ||
    typeof obj.hasPowerData !== "boolean"
  ) {
    return null;
  }
  // Strictly whitelist 6 threshold-only fields (never persist raw watts, kWh, or PAT tokens).
  return {
    deviceLabel: obj.deviceLabel.trim(),
    deviceKind: obj.deviceKind,
    cooking: obj.cooking,
    measuredAt: obj.measuredAt,
    checkedAt: obj.checkedAt,
    hasPowerData: obj.hasPowerData,
  };
}

function notifyLocalPatSignal(): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new Event(LOCAL_PAT_SIGNAL_KEY));
  }
}

/**
 * [EN] Saves a sanitized threshold-only PAT signal to sessionStorage on loopback hosts only.
 * [KR] 루프백(localhost)에서만 원시 전력값·토큰을 제외한 판정 스냅샷을 sessionStorage에 저장합니다.
 */
export function saveLocalPatSignal(snapshot: PatLocalSignalSnapshot, hostname?: string): boolean {
  if (!isLocalLoopbackHost(hostname) || typeof globalThis.sessionStorage === "undefined") return false;
  const clean = parseLocalPatSignal(snapshot);
  if (!clean) return false;
  try {
    globalThis.sessionStorage.setItem(LOCAL_PAT_SIGNAL_KEY, JSON.stringify(clean));
    notifyLocalPatSignal();
    return true;
  } catch {
    return false;
  }
}

/**
 * [EN] Loads and validates the threshold-only PAT signal from sessionStorage on loopback hosts only.
 * [KR] 루프백(localhost)에서만 sessionStorage의 로컬 PAT 판정 스냅샷을 검증해 불러옵니다.
 */
export function loadLocalPatSignal(hostname?: string): PatLocalSignalSnapshot | null {
  if (!isLocalLoopbackHost(hostname) || typeof globalThis.sessionStorage === "undefined") return null;
  try {
    const raw = globalThis.sessionStorage.getItem(LOCAL_PAT_SIGNAL_KEY);
    return raw ? parseLocalPatSignal(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/**
 * [EN] Removes the local PAT verification signal from sessionStorage on loopback hosts.
 * [KR] sessionStorage에 보관된 로컬 PAT 검증 스냅샷을 즉시 삭제합니다.
 */
export function clearLocalPatSignal(hostname?: string): void {
  if (!isLocalLoopbackHost(hostname) || typeof globalThis.sessionStorage === "undefined") return;
  try {
    globalThis.sessionStorage.removeItem(LOCAL_PAT_SIGNAL_KEY);
    notifyLocalPatSignal();
  } catch {
    // Ignore storage access restrictions in private browsing modes.
  }
}
