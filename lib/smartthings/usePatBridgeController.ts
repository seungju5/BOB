"use client";

/**
 * [EN] Controller hook for the local SmartThings PAT verification panel.
 *      Keeps one-time tokens strictly in memory, clears on pagehide/unmount,
 *      and communicates exclusively with the loopback bridge on 127.0.0.1.
 * [KR] 로컬 SmartThings 일회성 토큰(PAT) 연동 패널의 컨트롤러 훅입니다.
 *      토큰은 메모리에만 보관하며 화면 이탈 시 즉시 지우고, 로컬 브릿지(127.0.0.1)와만 통신합니다.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  clearLocalPatSignal,
  DEFAULT_PAT_BRIDGE_URL,
  isLocalLoopbackHost,
  parsePatDevices,
  parsePatHealth,
  parsePatStatus,
  patBridgeErrorMessage,
  saveLocalPatSignal,
  type PatDeviceSummary,
  type PatHealthResponse,
  type PatStatusResponse,
} from "./pat-types";

const AUTO_POLL_INTERVAL_MS = 30_000;
const subscribe = () => () => {};
const serverLocal = () => false;
const clientLocal = () => isLocalLoopbackHost();

export function usePatBridgeController(bridgeUrl = DEFAULT_PAT_BRIDGE_URL) {
  const isLocal = useSyncExternalStore(subscribe, clientLocal, serverLocal);
  const [health, setHealth] = useState<PatHealthResponse | null>(null);
  const [tokenInput, setTokenInput] = useState("");
  const [devices, setDevices] = useState<PatDeviceSummary[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedComponentId, setSelectedComponentId] = useState<string | null>(null);
  const [statusResult, setStatusResult] = useState<PatStatusResponse | null>(null);
  const [autoPoll, setAutoPoll] = useState(false);
  const [busy, setBusy] = useState<"health" | "devices" | "status" | null>(null);
  const [error, setError] = useState("");
  const busyRef = useRef(false);

  const clearMemory = useCallback(() => {
    setAutoPoll(false);
    setTokenInput("");
    setDevices(null);
    setSelectedId(null);
    setSelectedComponentId(null);
    setStatusResult(null);
    setError("");
    clearLocalPatSignal();
  }, []);

  const checkHealth = useCallback(async () => {
    if (!isLocal) return;
    setBusy("health");
    setError("");
    try {
      const res = await fetch(`${bridgeUrl}/api/smartthings/pat/health`, {
        method: "GET",
        cache: "no-store",
      });
      const data = parsePatHealth(await res.json());
      if (!res.ok || !data) {
        setHealth(null);
        setError(patBridgeErrorMessage("invalid_response"));
        return;
      }
      setHealth(data);
    } catch {
      setHealth(null);
      setError(patBridgeErrorMessage("bridge_offline"));
    } finally {
      setBusy(null);
    }
  }, [bridgeUrl, isLocal]);

  useEffect(() => {
    if (!isLocal) return;
    const initTimer = window.setTimeout(() => void checkHealth(), 0);
    window.addEventListener("pagehide", clearMemory);
    return () => {
      window.clearTimeout(initTimer);
      window.removeEventListener("pagehide", clearMemory);
      setTokenInput("");
    };
  }, [isLocal, checkHealth, clearMemory]);

  const buildHeaders = useCallback(() => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const trimmed = tokenInput.trim();
    if (trimmed) headers["X-SmartThings-PAT"] = trimmed;
    return headers;
  }, [tokenInput]);

  const loadDevices = useCallback(async () => {
    if (!isLocal) return;
    setBusy("devices");
    setError("");
    try {
      const res = await fetch(`${bridgeUrl}/api/smartthings/pat/devices`, {
        method: "POST",
        headers: buildHeaders(),
        cache: "no-store",
        body: "{}",
      });
      const json = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        setError(patBridgeErrorMessage(typeof json.error === "string" ? json.error : "unavailable"));
        return;
      }
      const parsed = parsePatDevices(json);
      if (!parsed) {
        setError(patBridgeErrorMessage("invalid_response"));
        return;
      }
      setDevices(parsed.devices);
      setStatusResult(null);
      setSelectedId(null);
      setSelectedComponentId(null);
      setAutoPoll(false);
    } catch {
      setError(patBridgeErrorMessage("bridge_offline"));
    } finally {
      setBusy(null);
    }
  }, [bridgeUrl, buildHeaders, isLocal]);

  const inspectDevice = useCallback(
    async (deviceId: string, componentId?: string) => {
      if (!isLocal) return;
      const cleanComponent = componentId?.trim() || undefined;
      busyRef.current = true;
      setBusy("status");
      setError("");
      setSelectedId(deviceId);
      setSelectedComponentId(cleanComponent ?? null);
      try {
        const res = await fetch(`${bridgeUrl}/api/smartthings/pat/status`, {
          method: "POST",
          headers: buildHeaders(),
          cache: "no-store",
          body: JSON.stringify({
            deviceId,
            ...(cleanComponent ? { componentId: cleanComponent } : {}),
          }),
        });
        const json = (await res.json()) as Record<string, unknown>;
        if (!res.ok) {
          const code = typeof json.error === "string" ? json.error : "unavailable";
          if (
            code === "reconnect_required" ||
            code === "pat_required" ||
            code === "permission_required" ||
            code === "invalid_component"
          ) {
            setAutoPoll(false);
          }
          setError(patBridgeErrorMessage(code));
          return;
        }
        const parsed = parsePatStatus(json);
        if (!parsed) {
          setError(patBridgeErrorMessage("invalid_response"));
          return;
        }
        setSelectedComponentId(parsed.device.componentId ?? cleanComponent ?? null);
        setStatusResult(parsed);
        saveLocalPatSignal({
          deviceLabel: parsed.device.label,
          deviceKind: parsed.device.deviceKind,
          cooking: parsed.reading ? parsed.reading.cooking : null,
          measuredAt: parsed.reading?.measuredAt ?? parsed.energy?.measuredAt ?? null,
          checkedAt: parsed.checkedAt,
          hasPowerData: parsed.hasPowerData,
        });
      } catch {
        setError(patBridgeErrorMessage("bridge_offline"));
      } finally {
        busyRef.current = false;
        setBusy(null);
      }
    },
    [bridgeUrl, buildHeaders, isLocal],
  );

  /**
   * [EN] Polls the selected plug every 30s only while auto-poll is enabled and the tab is visible.
   * [KR] 자동 조회가 켜져 있고 탭이 활성(visible) 상태일 때만 30초 간격으로 선택 기기를 재조회합니다.
   */
  useEffect(() => {
    if (!isLocal || !autoPoll || !selectedId) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && !busyRef.current) {
        void inspectDevice(selectedId, selectedComponentId ?? undefined);
      }
    }, AUTO_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [isLocal, autoPoll, selectedId, selectedComponentId, inspectDevice]);

  return {
    isLocal,
    health,
    tokenInput,
    setTokenInput,
    devices,
    selectedId,
    selectedComponentId,
    statusResult,
    autoPoll,
    setAutoPoll,
    busy,
    error,
    checkHealth,
    loadDevices,
    inspectDevice,
    clearMemory,
  };
}
