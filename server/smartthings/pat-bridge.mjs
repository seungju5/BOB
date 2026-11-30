/**
 * [EN] Loopback-only local SmartThings Personal Access Token (PAT) API bridge.
 *      Reads a 24-hour personal token from .env.local or a memory-only request header,
 *      queries SmartThings powerMeter devices/status, and returns threshold-only cooking signals.
 * [KR] 로컬(127.0.0.1) 전용 SmartThings 일회성 토큰(PAT) API 브릿지 서버입니다.
 *      .env.local 또는 메모리 전용 요청 헤더의 24시간 개인 토큰으로 전력 플러그를 조회하고,
 *      원시 전력값(W)은 노출·저장하지 않은 채 취사 기준 판정 결과와 측정 시각만 반환합니다.
 */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import criteria from './power-criteria.json' with { type: 'json' };
import { meterSignal } from './cooking-signal.mjs';
import { ApiError, identifier } from './security.mjs';
import { meterObservation, safeDevice, smartThingsClient } from './smartthings.mjs';
import { fetchTeamFirebaseInit } from './firebase-init-proxy.mjs';

const ALLOWED_ORIGINS = new Set([
  'http://localhost:3000', 'http://127.0.0.1:3000',
  'http://localhost:3001', 'http://127.0.0.1:3001',
]);
const MAX_BODY_BYTES = 16 * 1024;
const PAT_PATTERN = /^[A-Za-z0-9._-]{16,256}$/;

/**
 * [EN] Normalizes a PAT value by trimming whitespace and stripping an optional leading Bearer prefix.
 * [KR] 앞뒤 공백과 실수로 포함된 선행 Bearer 접두사를 제거해 PAT 값을 정규화합니다.
 */
export function normalizePat(raw) {
  return typeof raw === 'string' ? raw.trim().replace(/^Bearer\s+/i, '').trim() : '';
}

/**
 * [EN] Reads SMARTTHINGS_PAT from a local .env.local file without overwriting existing env vars.
 * [KR] 기존 환경변수를 덮어쓰지 않고 로컬 .env.local 파일에서 SMARTTHINGS_PAT 값을 읽습니다.
 */
export function loadEnvPat(envFilePath = resolve(import.meta.dirname, '../../.env.local')) {
  const fromProcess = normalizePat(process.env.SMARTTHINGS_PAT);
  if (fromProcess) return fromProcess;
  try {
    for (const rawLine of readFileSync(envFilePath, 'utf8').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const match = /^SMARTTHINGS_PAT\s*=\s*(.+)$/.exec(line);
      if (match) return normalizePat(match[1].trim().replace(/^(['"])(.*)\1$/, '$2'));
    }
  } catch { /* .env.local is optional when passing PAT via header */ }
  return '';
}

function corsHeaders(origin) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, X-SmartThings-PAT';
    headers.Vary = 'Origin';
  }
  return headers;
}

function jsonResponse(status, body, origin) {
  return { status, headers: corsHeaders(origin), body: JSON.stringify(body) };
}

export function classifyDeviceKind(device) {
  const { isVirtual } = safeDevice(device);
  return isVirtual === true ? 'virtual' : isVirtual === false ? 'recognized' : 'unknown';
}

/**
 * [EN] Returns a safe, uppercase SmartThings device type token (e.g. ZIGBEE, VIPER, UNKNOWN).
 * [KR] 안전한 대문자 SmartThings 기기 유형 식별자(ZIGBEE, VIPER, UNKNOWN 등)를 반환합니다.
 */
export function deviceTypeOf(device) {
  const raw = typeof device?.type === 'string' ? device.type.trim().toUpperCase() : '';
  return /^[A-Z0-9_]{1,32}$/.test(raw) ? raw : 'UNKNOWN';
}

/**
 * [EN] Lists device components that expose the SmartThings powerMeter capability.
 * [KR] 기기에서 powerMeter 기능을 지원하는 컴포넌트 목록을 추출합니다.
 */
export function resolveMeterComponents(device) {
  return (device?.components ?? []).filter(
    (part) => typeof part?.id === 'string' && part.id && part.capabilities?.some((c) => c.id === 'powerMeter'),
  );
}

/**
 * [EN] Resolves one powerMeter component ID by explicit request, sole meter, or 'main' fallback.
 * [KR] 명시적 지정, 단일 전력계, 또는 'main' 기본값 순으로 powerMeter 컴포넌트 ID를 결정합니다.
 */
export function selectMeterComponent(meters, requestedId = '') {
  if (requestedId) {
    const match = meters.find((part) => part.id === requestedId);
    if (!match) throw new ApiError(422, 'invalid_component');
    return match.id;
  }
  if (meters.length === 1) return meters[0].id;
  if (meters.some((part) => part.id === 'main')) return 'main';
  throw new ApiError(422, 'ambiguous_meter');
}

/**
 * [EN] Creates a testable PAT bridge request handler using the shared SmartThings client.
 * [KR] 공용 SmartThings 클라이언트를 재사용하는 테스트 가능한 PAT 브릿지 핸들러를 생성합니다.
 */
export function createPatBridgeHandler({
  envPat = '',
  client = smartThingsClient({ clientId: '', secret: '', redirect: '', appId: '' }),
  firebaseInit = () => fetchTeamFirebaseInit(),
  now = () => Date.now(),
} = {}) {
  const defaultToken = normalizePat(envPat);

  function resolveToken(headers) {
    const headerToken = normalizePat(headers?.['x-smartthings-pat']);
    const token = headerToken || defaultToken;
    if (!token) throw new ApiError(401, 'pat_required');
    if (!PAT_PATTERN.test(token)) throw new ApiError(400, 'invalid_pat_format');
    return token;
  }

  return async function handle({ method = 'GET', path = '/', headers = {}, bodyText = '' }) {
    const origin = typeof headers.origin === 'string' ? headers.origin : '';
    if (origin && !ALLOWED_ORIGINS.has(origin)) return jsonResponse(403, { error: 'invalid_origin' }, '');
    if (method === 'OPTIONS') return { status: 204, headers: corsHeaders(origin), body: '' };
    try {
      if (method === 'GET' && path === '/api/local/firebase-init') {
        return jsonResponse(200, await firebaseInit(), origin);
      }
      if (method === 'GET' && path === '/api/smartthings/pat/health') {
        return jsonResponse(200, {
          ok: true, mode: 'pat-local', hasEnvToken: Boolean(defaultToken),
          criteria: { cookMinWatts: criteria.highWatts, mergeGapMinutes: criteria.mergeGapMinutes },
        }, origin);
      }

      if (method === 'POST' && path === '/api/smartthings/pat/devices') {
        const token = resolveToken(headers);
        const rawDevices = await client.devices(token);
        const devices = (Array.isArray(rawDevices) ? rawDevices : [])
          .filter((item) => item && typeof item.deviceId === 'string')
          .map((item) => {
            const summary = safeDevice(item);
            const meterComponents = resolveMeterComponents(item).map((part) => part.id);
            return {
              ...summary,
              deviceKind: classifyDeviceKind(item),
              deviceType: deviceTypeOf(item),
              meterComponents,
              meteredComponentCount: meterComponents.length,
            };
          })
          .filter((item) => item.power);
        return jsonResponse(200, { devices, checkedAt: now() }, origin);
      }

      if (method === 'POST' && path === '/api/smartthings/pat/status') {
        const token = resolveToken(headers);
        let parsed = {};
        try {
          parsed = bodyText ? JSON.parse(bodyText) : {};
        } catch {
          throw new ApiError(400, 'invalid_json');
        }
        const deviceId = typeof parsed?.deviceId === 'string' ? parsed.deviceId.trim() : '';
        if (!identifier(deviceId)) throw new ApiError(400, 'invalid_device');
        const rawComponent = parsed?.componentId;
        const requestedComponent = typeof rawComponent === 'string' ? rawComponent.trim() : '';
        if (rawComponent !== undefined && rawComponent !== null && rawComponent !== '' && !identifier(requestedComponent)) {
          throw new ApiError(400, 'invalid_component');
        }

        const [deviceMeta, deviceStatus] = await Promise.all([client.device(token, deviceId), client.status(token, deviceId)]);
        const selectedComponentId = selectMeterComponent(resolveMeterComponents(deviceMeta), requestedComponent);
        const checkedAt = now();
        const signal = meterSignal(meterObservation(deviceStatus, checkedAt, selectedComponentId));
        const summary = safeDevice(deviceMeta);
        return jsonResponse(200, {
          format: 'bapmunna.personal-meter.v2',
          device: {
            id: summary.id, label: summary.label, deviceKind: classifyDeviceKind(deviceMeta),
            deviceType: deviceTypeOf(deviceMeta), componentId: selectedComponentId,
            ...(summary.isVirtual !== undefined ? { isVirtual: summary.isVirtual } : {}),
          },
          checkedAt, reading: signal.reading, energy: signal.energy,
          hasPowerData: Boolean(signal.reading || signal.energy),
        }, origin);
      }

      return jsonResponse(404, { error: 'not_found' }, origin);
    } catch (error) {
      if (error instanceof ApiError) return jsonResponse(error.status, { error: error.code }, origin);
      return jsonResponse(502, { error: 'upstream_unavailable' }, origin);
    }
  };
}

/**
 * [EN] Starts the loopback-only HTTP server for local PAT verification.
 * [KR] 로컬 PAT 검증을 위한 127.0.0.1 전용 HTTP 서버를 시작합니다.
 */
export function startPatBridgeServer({ port = Number(process.env.SMARTTHINGS_PAT_PORT || 8787) } = {}) {
  const envPat = loadEnvPat();
  const handle = createPatBridgeHandler({ envPat });

  const server = http.createServer(async (req, res) => {
    try {
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        if ((size += chunk.byteLength) > MAX_BODY_BYTES) {
          res.writeHead(413, corsHeaders(req.headers.origin || ''));
          return res.end('{"error":"request_too_large"}');
        }
        chunks.push(chunk);
      }
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const result = await handle({
        method: req.method || 'GET',
        path: url.pathname,
        headers: req.headers,
        bodyText: Buffer.concat(chunks, size).toString('utf8'),
      });
      res.writeHead(result.status, result.headers);
      res.end(result.body);
    } catch {
      res.writeHead(500, corsHeaders(''));
      res.end('{"error":"internal_error"}');
    }
  });

  server.listen(port, '127.0.0.1', () => {
    const tokenHint = envPat ? '감지됨' : '미설정 — 화면에서 1회 입력 가능';
    console.log(`[밥뭇나 PAT 브릿지] http://127.0.0.1:${port} 실행 중 (.env.local 토큰: ${tokenHint})`);
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) startPatBridgeServer();
