/**
 * [EN] Unit tests for the 24-hour AES-256-GCM encrypted per-user PAT background polling vault.
 *      Verifies encryption at rest, threshold-only writes (zero raw watts), 401 expiry cleanup + push notice.
 * [KR] 사용자별 24시간 암호화 PAT 백그라운드 폴링 저장소의 단위 테스트입니다.
 *      저장 시 암호화, 원시 전력값 비노출, 401 만료 자동 삭제 및 재입력 푸시 발송을 검증합니다.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createPilotPatVault } from '../pilot-pat-vault.mjs';
import { ApiError } from '../security.mjs';

const ENC_KEY = randomBytes(32).toString('base64');

function fakeDb() {
  const store = new Map();
  const docRef = (path) => ({
    id: path.split('/').pop(),
    async get() { return { id: path.split('/').pop(), exists: store.has(path), data: () => store.get(path), ref: docRef(path) }; },
    async set(val) { store.set(path, structuredClone(val)); },
    async delete() { store.delete(path); },
  });
  return {
    store,
    collection: (name) => ({
      doc: (id) => docRef(`${name}/${id}`),
      limit: () => ({
        async get() {
          const docs = [];
          for (const [k, v] of store.entries()) {
            if (k.startsWith(`${name}/`)) docs.push({ id: k.slice(name.length + 1), data: () => v, ref: docRef(k) });
          }
          return { docs };
        },
      }),
    }),
  };
}

test('pilotPatVault encrypts per-user PAT at rest, polls threshold-only status, and cleans up on 401 expiry', async () => {
  const db = fakeDb();
  let clock = Date.parse('2026-11-30T03:00:00.000Z');
  const pat = 'secret-friend-pat-token-abcdef123456';
  const patVault = createPilotPatVault({ db, encryptionKey: ENC_KEY, now: () => clock });

  const saved = await patVault.save('uid-friend-2', { pat, deviceId: 'plug-friend-01', componentId: 'main', deviceLabel: '친구집 플러그' });
  assert.equal(saved.active, true);
  assert.equal(JSON.stringify([...db.store.values()]).includes(pat), false, 'PAT must be encrypted at rest');

  const writes = [];
  const polledHooks = [];
  const pushes = [];
  let fail401 = false;
  const result = await patVault.pollAll({
    pilotStore: { async write(uid, sig) { writes.push({ uid, sig }); return { signal: sig }; } },
    smartthings: {
      async device(token, id) {
        assert.equal(token, pat);
        if (fail401) throw new ApiError(401, 'reconnect_required');
        return { deviceId: id, label: '친구집 플러그', type: 'ZIGBEE', components: [{ id: 'main', capabilities: [{ id: 'powerMeter' }] }] };
      },
      async status() {
        return { components: { main: { powerMeter: { power: { value: 785.4, unit: 'W', timestamp: new Date(clock - 30_000).toISOString() } } } } };
      },
    },
    onPolled: async (uid, rec) => { polledHooks.push({ uid, rec }); },
    sendPushToUser: async (uid, payload) => { pushes.push({ uid, payload }); return { sent: 1 }; },
  });

  assert.deepEqual(result, { polled: 1, expired: 0 });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].uid, 'uid-friend-2');
  assert.equal(writes[0].sig.cooking, true);
  assert.equal(JSON.stringify(writes).includes('785.4'), false, 'raw watts must never be saved');
  assert.equal(polledHooks.length, 1);

  fail401 = true;
  const expiredRes = await patVault.pollAll({
    pilotStore: { async write() {} },
    smartthings: { async device() { throw new ApiError(401, 'reconnect_required'); }, async status() {} },
    sendPushToUser: async (uid, payload) => { pushes.push({ uid, payload }); return { sent: 1 }; },
  });
  assert.deepEqual(expiredRes, { polled: 0, expired: 1 });
  assert.equal(pushes.length, 1);
  assert.ok(pushes[0].payload.title.includes('만료'));
  assert.equal((await patVault.status('uid-friend-2')).active, false);
});
