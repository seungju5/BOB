/**
 * [EN] Unit tests for local SmartThings PAT bridge JSON validators and loopback-only signal storage.
 * [KR] 로컬 SmartThings PAT 브릿지 JSON 검증기 및 루프백 전용 신호 저장소 단위 테스트입니다.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearLocalPatSignal,
  isLocalLoopbackHost,
  loadLocalPatSignal,
  LOCAL_PAT_SIGNAL_KEY,
  parsePatDevices,
  parsePatHealth,
  parsePatStatus,
  patBridgeErrorMessage,
  saveLocalPatSignal,
  type PatLocalSignalSnapshot,
} from "@/lib/smartthings/pat-types";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  };
}

describe("SmartThings PAT bridge model validation", () => {
  it("allows only localhost and 127.0.0.1 as loopback hosts", () => {
    expect(isLocalLoopbackHost("localhost")).toBe(true);
    expect(isLocalLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLocalLoopbackHost("warming-up-bapmunna.web.app")).toBe(false);
    expect(isLocalLoopbackHost("")).toBe(false);
  });

  it("validates PAT health payload", () => {
    expect(
      parsePatHealth({
        ok: true,
        mode: "pat-local",
        hasEnvToken: true,
        criteria: { cookMinWatts: 700, mergeGapMinutes: 10 },
      }),
    ).toEqual({
      ok: true,
      mode: "pat-local",
      hasEnvToken: true,
      criteria: { cookMinWatts: 700, mergeGapMinutes: 10 },
    });
    expect(parsePatHealth({ ok: false })).toBeNull();
  });

  it("validates PAT devices and status payloads without raw watts", () => {
    const now = Date.parse("2026-11-27T04:00:00.000Z");
    const devices = parsePatDevices({
      checkedAt: now,
      devices: [
        {
          id: "plug-1",
          label: "밥솥 플러그",
          power: true,
          energy: true,
          deviceKind: "recognized",
          meteredComponentCount: 1,
          isVirtual: false,
        },
      ],
    });
    expect(devices?.devices).toHaveLength(1);
    expect(devices?.devices[0].deviceKind).toBe("recognized");

    const status = parsePatStatus({
      format: "bapmunna.personal-meter.v2",
      device: { id: "plug-1", label: "밥솥 플러그", deviceKind: "recognized", isVirtual: false },
      checkedAt: now,
      reading: { cooking: true, measuredAt: now - 60000 },
      energy: { measuredAt: now - 60000 },
      hasPowerData: true,
    });
    expect(status?.reading?.cooking).toBe(true);
    expect(status?.hasPowerData).toBe(true);
    expect(patBridgeErrorMessage("reconnect_required")).toContain("401");
    expect(patBridgeErrorMessage("invalid_component")).toContain("콘센트 채널");
  });

  it("parses deviceType and multi-outlet meterComponents / componentId safely", () => {
    const now = Date.parse("2026-11-27T04:15:00.000Z");
    const devices = parsePatDevices({
      checkedAt: now,
      devices: [{
        id: "strip-1", label: "주방 4구 멀티탭", power: true, energy: true,
        deviceKind: "recognized", deviceType: "ZIGBEE", meteredComponentCount: 2,
        meterComponents: ["outlet1", "outlet2", "outlet2", ""], isVirtual: false,
      }],
    });
    expect(devices?.devices[0].deviceType).toBe("ZIGBEE");
    expect(devices?.devices[0].meterComponents).toEqual(["outlet1", "outlet2"]);

    const status = parsePatStatus({
      format: "bapmunna.personal-meter.v2",
      device: {
        id: "strip-1", label: "주방 4구 멀티탭", deviceKind: "recognized",
        deviceType: "ZIGBEE", componentId: "outlet2", isVirtual: false,
      },
      checkedAt: now,
      reading: { cooking: false, measuredAt: now - 30_000 },
      energy: null,
      hasPowerData: true,
    });
    expect(status?.device.deviceType).toBe("ZIGBEE");
    expect(status?.device.componentId).toBe("outlet2");
  });
});

describe("Local PAT signal sessionStorage helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("saves, loads, and clears sanitized threshold-only signal on loopback hosts", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("sessionStorage", storage);
    const now = Date.parse("2026-11-27T04:00:00.000Z");

    const dirtyInput = {
      deviceLabel: "밥솥 플러그",
      deviceKind: "recognized",
      cooking: true,
      measuredAt: now - 30_000,
      checkedAt: now,
      hasPowerData: true,
      watts: 842.5,
      kwh: 12.34,
      token: "dummy-pat-must-never-persist",
      pat: "dummy-pat-2",
    } as unknown as PatLocalSignalSnapshot;

    expect(saveLocalPatSignal(dirtyInput, "localhost")).toBe(true);

    const rawStored = storage.getItem(LOCAL_PAT_SIGNAL_KEY);
    expect(rawStored).not.toBeNull();
    expect(rawStored).not.toContain("watts");
    expect(rawStored).not.toContain("842.5");
    expect(rawStored).not.toContain("kwh");
    expect(rawStored).not.toContain("12.34");
    expect(rawStored).not.toContain("dummy-pat");

    const loaded = loadLocalPatSignal("127.0.0.1");
    expect(loaded).toEqual({
      deviceLabel: "밥솥 플러그",
      deviceKind: "recognized",
      cooking: true,
      measuredAt: now - 30_000,
      checkedAt: now,
      hasPowerData: true,
    });
    expect(Object.keys(loaded ?? {}).sort()).toEqual([
      "checkedAt",
      "cooking",
      "deviceKind",
      "deviceLabel",
      "hasPowerData",
      "measuredAt",
    ]);

    clearLocalPatSignal("localhost");
    expect(storage.getItem(LOCAL_PAT_SIGNAL_KEY)).toBeNull();
    expect(loadLocalPatSignal("localhost")).toBeNull();
  });

  it("refuses to save or load signals on non-loopback hostnames", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("sessionStorage", storage);
    const now = Date.parse("2026-11-27T04:00:00.000Z");

    const snapshot: PatLocalSignalSnapshot = {
      deviceLabel: "밥솥 플러그",
      deviceKind: "recognized",
      cooking: false,
      measuredAt: now,
      checkedAt: now,
      hasPowerData: true,
    };

    expect(saveLocalPatSignal(snapshot, "warming-up-bapmunna.web.app")).toBe(false);
    expect(storage.getItem(LOCAL_PAT_SIGNAL_KEY)).toBeNull();

    // Even if storage already has a loopback snapshot, non-loopback hosts must receive null.
    expect(saveLocalPatSignal(snapshot, "localhost")).toBe(true);
    expect(loadLocalPatSignal("warming-up-bapmunna.web.app")).toBeNull();
    expect(loadLocalPatSignal("")).toBeNull();
  });

  it("strips extra raw fields on load and rejects malformed storage JSON", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("sessionStorage", storage);
    const now = Date.parse("2026-11-27T04:00:00.000Z");

    storage.setItem(
      LOCAL_PAT_SIGNAL_KEY,
      JSON.stringify({
        deviceLabel: "주방 플러그",
        deviceKind: "virtual",
        cooking: null,
        measuredAt: null,
        checkedAt: now,
        hasPowerData: false,
        watts: 999,
        accessToken: "dummy-secret",
      }),
    );

    const loaded = loadLocalPatSignal("localhost");
    expect(loaded).toEqual({
      deviceLabel: "주방 플러그",
      deviceKind: "virtual",
      cooking: null,
      measuredAt: null,
      checkedAt: now,
      hasPowerData: false,
    });
    expect("watts" in (loaded ?? {})).toBe(false);
    expect("accessToken" in (loaded ?? {})).toBe(false);

    storage.setItem(LOCAL_PAT_SIGNAL_KEY, "{broken-json");
    expect(loadLocalPatSignal("localhost")).toBeNull();
  });
});
