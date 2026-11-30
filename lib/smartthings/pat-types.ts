/**
 * [EN] Model types and runtime JSON I/O validators for the local SmartThings PAT bridge.
 * [KR] 로컬 SmartThings 일회성 토큰(PAT) 브릿지 연동용 데이터 모델과 JSON 입출력 검증기입니다.
 */
import type { SmartThingsEnergy, SmartThingsReading } from "@/lib/firebase/smartthings";
import { asRecord, isPatDeviceKind, isPositiveTimestamp, type PatDeviceKind } from "./pat-local-signal";

export {
  clearLocalPatSignal, isLocalLoopbackHost, loadLocalPatSignal, LOCAL_PAT_SIGNAL_KEY,
  saveLocalPatSignal, type PatDeviceKind, type PatLocalSignalSnapshot,
} from "./pat-local-signal";

export const DEFAULT_PAT_BRIDGE_URL = "http://127.0.0.1:8787";

export interface PatHealthResponse {
  ok: true;
  mode: "pat-local";
  hasEnvToken: boolean;
  criteria: { cookMinWatts: number; mergeGapMinutes: number };
}

export interface PatDeviceSummary {
  id: string;
  label: string;
  power: boolean;
  energy: boolean;
  deviceKind: PatDeviceKind;
  meteredComponentCount: number;
  deviceType?: string;
  meterComponents?: string[];
  isVirtual?: boolean;
}

export interface PatDevicesResponse {
  devices: PatDeviceSummary[];
  checkedAt: number;
}

export interface PatStatusResponse {
  format: "bapmunna.personal-meter.v2";
  device: {
    id: string;
    label: string;
    deviceKind: PatDeviceKind;
    deviceType?: string;
    componentId?: string;
    isVirtual?: boolean;
  };
  checkedAt: number;
  reading: SmartThingsReading | null;
  energy: SmartThingsEnergy | null;
  hasPowerData: boolean;
}

function parseOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function parseComponentList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const clean = Array.from(
    new Set(
      value
        .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
        .map((entry) => entry.trim()),
    ),
  );
  return clean.length > 0 ? clean : undefined;
}

/**
 * [EN] Validates the JSON response from GET /api/smartthings/pat/health.
 * [KR] GET /api/smartthings/pat/health 응답 JSON의 규격을 검증합니다.
 */
export function parsePatHealth(input: unknown): PatHealthResponse | null {
  const obj = asRecord(input);
  const criteria = asRecord(obj?.criteria);
  if (
    !obj || obj.ok !== true || obj.mode !== "pat-local" || typeof obj.hasEnvToken !== "boolean" ||
    !criteria || typeof criteria.cookMinWatts !== "number" || typeof criteria.mergeGapMinutes !== "number"
  ) return null;
  return {
    ok: true, mode: "pat-local", hasEnvToken: obj.hasEnvToken,
    criteria: { cookMinWatts: criteria.cookMinWatts, mergeGapMinutes: criteria.mergeGapMinutes },
  };
}

/**
 * [EN] Validates the JSON response from POST /api/smartthings/pat/devices.
 * [KR] POST /api/smartthings/pat/devices 응답 JSON의 규격을 검증합니다.
 */
export function parsePatDevices(input: unknown): PatDevicesResponse | null {
  const obj = asRecord(input);
  if (!obj || !Array.isArray(obj.devices) || !isPositiveTimestamp(obj.checkedAt)) return null;
  const devices: PatDeviceSummary[] = [];
  for (const raw of obj.devices) {
    const item = asRecord(raw);
    if (
      !item || typeof item.id !== "string" || !item.id.trim() ||
      typeof item.label !== "string" || !item.label.trim() ||
      typeof item.power !== "boolean" || typeof item.energy !== "boolean" ||
      !isPatDeviceKind(item.deviceKind) || typeof item.meteredComponentCount !== "number"
    ) return null;
    const deviceType = parseOptionalString(item.deviceType);
    const meterComponents = parseComponentList(item.meterComponents);
    devices.push({
      id: item.id, label: item.label, power: item.power, energy: item.energy,
      deviceKind: item.deviceKind, meteredComponentCount: item.meteredComponentCount,
      ...(deviceType ? { deviceType } : {}),
      ...(meterComponents ? { meterComponents } : {}),
      ...(typeof item.isVirtual === "boolean" ? { isVirtual: item.isVirtual } : {}),
    });
  }
  return { devices, checkedAt: obj.checkedAt };
}

/**
 * [EN] Validates the JSON response from POST /api/smartthings/pat/status.
 * [KR] POST /api/smartthings/pat/status 응답 JSON의 규격을 검증합니다.
 */
export function parsePatStatus(input: unknown): PatStatusResponse | null {
  const obj = asRecord(input);
  const device = asRecord(obj?.device);
  if (
    !obj || obj.format !== "bapmunna.personal-meter.v2" || !device ||
    typeof device.id !== "string" || typeof device.label !== "string" ||
    !isPatDeviceKind(device.deviceKind) || !isPositiveTimestamp(obj.checkedAt) ||
    typeof obj.hasPowerData !== "boolean"
  ) return null;
  let reading: SmartThingsReading | null = null;
  if (obj.reading !== null) {
    const raw = asRecord(obj.reading);
    if (!raw || typeof raw.cooking !== "boolean" || !isPositiveTimestamp(raw.measuredAt)) return null;
    reading = { cooking: raw.cooking, measuredAt: raw.measuredAt };
  }
  let energy: SmartThingsEnergy | null = null;
  if (obj.energy !== null) {
    const raw = asRecord(obj.energy);
    if (!raw || !isPositiveTimestamp(raw.measuredAt)) return null;
    energy = { measuredAt: raw.measuredAt };
  }
  const deviceType = parseOptionalString(device.deviceType);
  const componentId = parseOptionalString(device.componentId);
  return {
    format: "bapmunna.personal-meter.v2",
    device: {
      id: device.id, label: device.label, deviceKind: device.deviceKind,
      ...(deviceType ? { deviceType } : {}),
      ...(componentId ? { componentId } : {}),
      ...(typeof device.isVirtual === "boolean" ? { isVirtual: device.isVirtual } : {}),
    },
    checkedAt: obj.checkedAt, reading, energy, hasPowerData: obj.hasPowerData,
  };
}

/**
 * [EN] Translates PAT bridge error codes into user-safe Korean guidance.
 * [KR] PAT 브릿지 오류 코드를 사용자에게 안전한 한글 안내 문구로 변환합니다.
 */
export function patBridgeErrorMessage(code: string): string {
  const map: Record<string, string> = {
    bridge_offline: "로컬 PAT 브릿지 서버가 꺼져 있어요. 터미널에서 npm run dev:pat 을 먼저 실행해 주세요.",
    pat_required: "일회성 토큰(PAT)이 필요해요. .env.local 에 넣거나 아래 입력창에 붙여 넣어 주세요.",
    invalid_pat_format: "토큰 형식을 확인해 주세요. 공백 없이 발급받은 PAT 전체를 입력해 주세요.",
    reconnect_required: "SmartThings 인증이 만료되었거나 토큰이 올바르지 않아요(401). 새 24시간 PAT를 발급해 주세요.",
    permission_required: "SmartThings 권한이 부족해요(403). PAT 발급 시 기기 읽기 권한(r:devices:*)을 포함해 주세요.",
    ambiguous_meter: "단일 전력계 채널을 구분할 수 없는 기기예요. 스마트 플러그를 선택해 주세요.",
    invalid_component: "선택한 콘센트 채널을 찾지 못했어요. 멀티탭의 다른 채널을 선택해 주세요.",
    invalid_response: "브릿지 응답 형식을 확인할 수 없어요.",
  };
  return map[code] ?? "SmartThings 전력 조회를 마치지 못했어요. 토큰과 네트워크 상태를 확인해 주세요.";
}
