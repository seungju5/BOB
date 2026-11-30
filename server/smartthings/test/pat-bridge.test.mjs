/**
 * [EN] Node test suite for the loopback-only local SmartThings PAT bridge handler.
 *      Verifies CORS, C2C VIPER plugs, multi-outlet component selection, Bearer stripping, and raw-watt redaction.
 * [KR] 로컬 SmartThings PAT 브릿지 핸들러의 단위 테스트입니다.
 *      루프백 CORS, C2C VIPER 플러그, 멀티탭 채널 선택, Bearer 정규화, 원시 전력값 비노출을 검증합니다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPatBridgeHandler, loadEnvPat } from '../pat-bridge.mjs';
import { ApiError } from '../security.mjs';

const samplePlug = {
  deviceId: 'plug-rice-01', label: '안방 밥솥 플러그', type: 'ZIGBEE',
  components: [{
    id: 'main',
    capabilities: [{ id: 'powerMeter' }, { id: 'energyMeter' }],
    categories: [{ name: 'SmartPlug', categoryType: 'manufacturer' }],
  }],
};

const postJson = (handle, path, body, headers = { origin: 'http://localhost:3000' }) =>
  handle({ method: 'POST', path, headers, ...(body ? { bodyText: JSON.stringify(body) } : {}) });

test('PAT bridge enforces loopback CORS and blocks foreign origins', async () => {
  const handle = createPatBridgeHandler({ envPat: 'test-pat-token-1234567890' });
  const blocked = await handle({ method: 'GET', path: '/api/smartthings/pat/health', headers: { origin: 'https://evil.example.com' } });
  assert.equal(blocked.status, 403);
  assert.deepEqual(JSON.parse(blocked.body), { error: 'invalid_origin' });

  const allowed = await handle({ method: 'GET', path: '/api/smartthings/pat/health', headers: { origin: 'http://localhost:3000' } });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers['Access-Control-Allow-Origin'], 'http://localhost:3000');
  const body = JSON.parse(allowed.body);
  assert.equal(body.ok, true);
  assert.equal(body.hasEnvToken, true);
  assert.equal(body.criteria.cookMinWatts, 700);
});

test('PAT bridge lists powerMeter devices and strips raw watts on status', async () => {
  const now = Date.parse('2026-11-27T04:00:00.000Z');
  const measuredIso = '2026-11-27T03:58:00.000Z';
  const secretPat = 'my-secret-24h-pat-value-9999';
  let receivedToken = '';

  const fakeClient = {
    async devices(token) { receivedToken = token; return [samplePlug]; },
    async device(token, id) { assert.equal(token, secretPat); assert.equal(id, 'plug-rice-01'); return samplePlug; },
    async status() {
      return {
        components: {
          main: {
            powerMeter: { power: { value: 920.5, unit: 'W', timestamp: measuredIso } },
            energyMeter: { energy: { value: 12.34, unit: 'kWh', timestamp: measuredIso } },
          },
        },
      };
    },
  };

  const handle = createPatBridgeHandler({ client: fakeClient, now: () => now });
  const headers = { origin: 'http://localhost:3000', 'x-smartthings-pat': secretPat };
  const listRes = await postJson(handle, '/api/smartthings/pat/devices', null, headers);
  assert.equal(listRes.status, 200);
  assert.equal(receivedToken, secretPat);
  const listJson = JSON.parse(listRes.body);
  assert.equal(listJson.devices.length, 1);
  assert.equal(listJson.devices[0].deviceKind, 'recognized');

  const statusRes = await postJson(handle, '/api/smartthings/pat/status', { deviceId: 'plug-rice-01' }, headers);
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.body.includes('920.5'), false, 'raw watts must never be exposed');
  assert.equal(statusRes.body.includes('12.34'), false, 'raw kWh must never be exposed');
  assert.equal(statusRes.body.includes(secretPat), false, 'PAT must never be echoed');

  const statusJson = JSON.parse(statusRes.body);
  assert.equal(statusJson.format, 'bapmunna.personal-meter.v2');
  assert.equal(statusJson.reading.cooking, true);
  assert.equal(statusJson.reading.measuredAt, Date.parse(measuredIso));
  assert.equal(statusJson.energy.measuredAt, Date.parse(measuredIso));
  assert.equal(statusJson.hasPowerData, true);
});

test('PAT bridge maps expired SmartThings token (401) to reconnect_required without leaking secret', async () => {
  const fakeClient = { async devices() { throw new ApiError(401, 'reconnect_required'); } };
  const handle = createPatBridgeHandler({ envPat: 'expired-pat-token-123456', client: fakeClient });
  const res = await postJson(handle, '/api/smartthings/pat/devices', null, { origin: 'http://127.0.0.1:3000' });
  assert.equal(res.status, 401);
  assert.deepEqual(JSON.parse(res.body), { error: 'reconnect_required' });
});

test('PAT bridge supports C2C VIPER plugs with deviceType, meterComponents, and threshold-only reading', async () => {
  const now = Date.parse('2026-11-27T05:00:00.000Z');
  const measuredIso = '2026-11-27T04:59:00.000Z';
  const viperPlug = {
    deviceId: 'plug-c2c-viper-01', label: '거실 다원 플러그', type: 'VIPER',
    components: [{ id: 'main', capabilities: [{ id: 'powerMeter' }, { id: 'switch' }] }],
  };
  const fakeClient = {
    devices: async () => [viperPlug],
    device: async () => viperPlug,
    status: async () => ({ components: { main: { powerMeter: { power: { value: 845.2, unit: 'W', timestamp: measuredIso } } } } }),
  };

  const handle = createPatBridgeHandler({ envPat: 'viper-pat-token-1234567890', client: fakeClient, now: () => now });
  const listRes = await postJson(handle, '/api/smartthings/pat/devices', null);
  assert.equal(listRes.status, 200);
  const listed = JSON.parse(listRes.body).devices[0];
  assert.equal(listed.deviceKind, 'unknown');
  assert.equal(listed.deviceType, 'VIPER');
  assert.deepEqual(listed.meterComponents, ['main']);
  assert.equal(listed.meteredComponentCount, 1);

  const statusRes = await postJson(handle, '/api/smartthings/pat/status', { deviceId: 'plug-c2c-viper-01' });
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.body.includes('845.2'), false, 'raw watts must never be exposed');
  assert.equal(statusRes.body.includes('viper-pat-token'), false, 'PAT must never be echoed');

  const statusJson = JSON.parse(statusRes.body);
  assert.equal(statusJson.format, 'bapmunna.personal-meter.v2');
  assert.equal(statusJson.device.deviceKind, 'unknown');
  assert.equal(statusJson.device.deviceType, 'VIPER');
  assert.equal(statusJson.device.componentId, 'main');
  assert.equal(statusJson.reading.cooking, true);
  assert.equal(statusJson.reading.measuredAt, Date.parse(measuredIso));
  assert.equal(statusJson.hasPowerData, true);
});

test('PAT bridge enforces explicit componentId on multi-outlet power strips and strips raw watts/kWh', async () => {
  const now = Date.parse('2026-11-27T05:10:00.000Z');
  const measuredIso = '2026-11-27T05:09:30.000Z';
  const multiStrip = {
    deviceId: 'strip-multi-02', label: '주방 2구 스마트 멀티탭', type: 'ENDPOINT_APP',
    components: [
      { id: 'outlet1', capabilities: [{ id: 'powerMeter' }, { id: 'energyMeter' }] },
      { id: 'outlet2', capabilities: [{ id: 'powerMeter' }, { id: 'energyMeter' }] },
    ],
  };
  const mainStrip = {
    deviceId: 'strip-main-03', label: '주방 메인 멀티탭', type: 'ZIGBEE',
    components: [{ id: 'main', capabilities: [{ id: 'powerMeter' }] }, { id: 'outlet1', capabilities: [{ id: 'powerMeter' }] }],
  };
  const fakeClient = {
    devices: async () => [multiStrip, mainStrip],
    device: async (_t, id) => (id === 'strip-main-03' ? mainStrip : multiStrip),
    status: async (_t, id) => (id === 'strip-main-03'
      ? { components: { main: { powerMeter: { power: { value: 30, unit: 'W', timestamp: measuredIso } } } } }
      : {
          components: {
            outlet1: {
              powerMeter: { power: { value: 42.1, unit: 'W', timestamp: measuredIso } },
              energyMeter: { energy: { value: 1.11, unit: 'kWh', timestamp: measuredIso } },
            },
            outlet2: {
              powerMeter: { power: { value: 1055.7, unit: 'W', timestamp: measuredIso } },
              energyMeter: { energy: { value: 9.87, unit: 'kWh', timestamp: measuredIso } },
            },
          },
        }),
  };

  const handle = createPatBridgeHandler({ envPat: 'strip-pat-token-1234567890', client: fakeClient, now: () => now });
  const headers = { origin: 'http://127.0.0.1:3000' };
  const listRes = await postJson(handle, '/api/smartthings/pat/devices', null, headers);
  assert.equal(listRes.status, 200);
  const listed = JSON.parse(listRes.body).devices[0];
  assert.equal(listed.deviceType, 'ENDPOINT_APP');
  assert.deepEqual(listed.meterComponents, ['outlet1', 'outlet2']);
  assert.equal(listed.meteredComponentCount, 2);

  const ambiguous = await postJson(handle, '/api/smartthings/pat/status', { deviceId: 'strip-multi-02' }, headers);
  assert.equal(ambiguous.status, 422);
  assert.deepEqual(JSON.parse(ambiguous.body), { error: 'ambiguous_meter' });

  const unknownComp = await postJson(handle, '/api/smartthings/pat/status', { deviceId: 'strip-multi-02', componentId: 'outlet9' }, headers);
  assert.equal(unknownComp.status, 422);
  assert.deepEqual(JSON.parse(unknownComp.body), { error: 'invalid_component' });

  const badFormat = await postJson(handle, '/api/smartthings/pat/status', { deviceId: 'strip-multi-02', componentId: '../bad' }, headers);
  assert.equal(badFormat.status, 400);
  assert.deepEqual(JSON.parse(badFormat.body), { error: 'invalid_component' });

  const okRes = await postJson(handle, '/api/smartthings/pat/status', { deviceId: 'strip-multi-02', componentId: 'outlet2' }, headers);
  assert.equal(okRes.status, 200);
  for (const leak of ['42.1', '1.11', '1055.7', '9.87', 'strip-pat-token']) {
    assert.equal(okRes.body.includes(leak), false, `must not expose ${leak}`);
  }
  const okJson = JSON.parse(okRes.body);
  assert.equal(okJson.format, 'bapmunna.personal-meter.v2');
  assert.equal(okJson.device.componentId, 'outlet2');
  assert.equal(okJson.device.deviceType, 'ENDPOINT_APP');
  assert.equal(okJson.reading.cooking, true);
  assert.equal(okJson.reading.measuredAt, Date.parse(measuredIso));
  assert.equal(okJson.energy.measuredAt, Date.parse(measuredIso));
  assert.equal(okJson.hasPowerData, true);

  const mainFallback = await postJson(handle, '/api/smartthings/pat/status', { deviceId: 'strip-main-03' }, headers);
  assert.equal(mainFallback.status, 200);
  assert.equal(JSON.parse(mainFallback.body).device.componentId, 'main');
  assert.equal(JSON.parse(mainFallback.body).reading.cooking, false);
});

test('PAT bridge strips optional Bearer prefix from header and env without leaking token', async () => {
  const secretPat = 'my-secret-24h-pat-value-9999';
  const receivedTokens = [];
  const fakeClient = { async devices(token) { receivedTokens.push(token); return [samplePlug]; } };

  const handle = createPatBridgeHandler({ client: fakeClient });
  const res = await postJson(handle, '/api/smartthings/pat/devices', null, { origin: 'http://localhost:3000', 'x-smartthings-pat': `Bearer ${secretPat}` });
  assert.equal(res.status, 200);
  assert.deepEqual(receivedTokens, [secretPat]);
  assert.equal(res.body.includes(secretPat), false, 'PAT must never be echoed');
  assert.equal(res.body.includes('Bearer'), false, 'Bearer prefix must never be echoed');

  const badRes = await postJson(handle, '/api/smartthings/pat/devices', null, { origin: 'http://localhost:3000', 'x-smartthings-pat': 'Bearer short' });
  assert.equal(badRes.status, 400);
  assert.deepEqual(JSON.parse(badRes.body), { error: 'invalid_pat_format' });

  const prevEnv = process.env.SMARTTHINGS_PAT;
  delete process.env.SMARTTHINGS_PAT;
  const tmpDir = mkdtempSync(join(tmpdir(), 'pat-bridge-env-'));
  try {
    const envFile = join(tmpDir, '.env.local');
    writeFileSync(envFile, `SMARTTHINGS_PAT="bearer ${secretPat}"\n`);
    assert.equal(loadEnvPat(envFile), secretPat);
    process.env.SMARTTHINGS_PAT = `Bearer ${secretPat}`;
    assert.equal(loadEnvPat(envFile), secretPat);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
    if (prevEnv === undefined) delete process.env.SMARTTHINGS_PAT;
    else process.env.SMARTTHINGS_PAT = prevEnv;
  }
});

test('PAT bridge proxies validated public Firebase init only for loopback origins', async () => {
  const sample = { apiKey: 'AIzaSyTest00000000000000000000000000000', appId: '1:123:web:abc', projectId: 'warming-up-bapmunna', authDomain: 'warming-up-bapmunna.firebaseapp.com' };
  const handle = createPatBridgeHandler({ firebaseInit: async () => sample });
  const ok = await handle({ method: 'GET', path: '/api/local/firebase-init', headers: { origin: 'http://localhost:3001' } });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body), sample);
  const denied = await handle({ method: 'GET', path: '/api/local/firebase-init', headers: { origin: 'https://evil.example.com' } });
  assert.equal(denied.status, 403);
});
