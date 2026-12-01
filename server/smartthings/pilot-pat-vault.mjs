/**
 * [EN] AES-256-GCM encrypted 24-hour per-user SmartThings PAT store & background poller.
 *      Allows any signed-in Gmail guardian to opt into automatic 15-minute server-side plug polling
 *      for 24 hours without keeping the app open. Auto-deletes on expiry/401 and never logs raw watts or PATs.
 * [KR] 다른 Gmail 보호자도 앱을 닫아 둔 채 24시간 동안 본인 집 스마트플러그를 15분마다 자동 조회할 수 있도록
 *      PAT를 AES-256-GCM 암호화(24시간 TTL)로 보관·폴링하는 서버 전용 모듈입니다. 원시 전력값·토큰은 절대 노출하지 않습니다.
 */
import { computeRelativeCookThreshold, meterSignal } from './cooking-signal.mjs';
import { collectPatPowerWatts, extractPatPowerHistoryEntries, fetchPatHistoryRaw } from './pilot-history.mjs';
import { ApiError, hash, identifier, vault } from './security.mjs';
import { meterObservation, safeDevice } from './smartthings.mjs';

export const PAT_VAULT_COLLECTION = 'bapmunnaPilotPatPolls';
export const PAT_TTL_MS = 24 * 60 * 60_000;
const PAT_PATTERN = /^[A-Za-z0-9._-]{16,256}$/;
const MAX_ACTIVE_POLLS = 50;

const classifyKind = (device) => {
  const { isVirtual } = safeDevice(device);
  return isVirtual === true ? 'virtual' : isVirtual === false ? 'recognized' : 'unknown';
};

/**
 * [EN] Creates an AES-256-GCM encrypted 24h per-user PAT background polling store.
 * [KR] 사용자별 24시간 암호화 PAT 백그라운드 폴링 저장소를 생성합니다.
 */
export function createPilotPatVault({ db, encryptionKey, now = () => Date.now() }) {
  if (!db || !encryptionKey) return null;
  const protect = vault(encryptionKey);
  const col = () => db.collection(PAT_VAULT_COLLECTION);
  const docId = (uid) => hash(uid);
  const aad = (uid) => `pilot-pat-poll:v1:${uid}`;

  async function save(uid, { pat, deviceId, componentId = 'main', deviceLabel = '' }) {
    const cleanPat = typeof pat === 'string' ? pat.trim().replace(/^Bearer\s+/i, '').trim() : '';
    if (!PAT_PATTERN.test(cleanPat)) throw new ApiError(400, 'invalid_pat_format');
    if (!identifier(deviceId)) throw new ApiError(400, 'invalid_device');
    const cleanComp = typeof componentId === 'string' && identifier(componentId.trim()) ? componentId.trim() : 'main';
    const ts = now();
    const expiresAt = ts + PAT_TTL_MS;
    const encrypted = protect.seal({ pat: cleanPat, deviceId, componentId: cleanComp, deviceLabel: String(deviceLabel || '').slice(0, 80) }, aad(uid));
    await col().doc(docId(uid)).set({ ownerUid: uid, encrypted, expiresAt, updatedAt: ts });
    return { active: true, expiresAt };
  }

  async function remove(uid) {
    await col().doc(docId(uid)).delete();
    return { active: false, expiresAt: null };
  }

  async function status(uid) {
    const snap = await col().doc(docId(uid)).get();
    if (!snap.exists) return { active: false, expiresAt: null };
    const data = snap.data();
    const expiresAt = typeof data?.expiresAt === 'number' ? data.expiresAt : 0;
    if (expiresAt <= now()) {
      await snap.ref.delete().catch(() => {});
      return { active: false, expiresAt: null };
    }
    return { active: true, expiresAt };
  }

  /**
   * [EN] Polls all active per-user encrypted PAT entries, writing threshold-only signals to each user's pilot ledger.
   * [KR] 유효한 사용자별 암호화 PAT를 순회 조회해 각 계정의 35일 원장에 임계치 판정 결과만 누적하고 결식 알림을 평가합니다.
   */
  async function pollAll({ pilotStore, smartthings, onPolled, sendPushToUser }) {
    const snap = await col().limit(MAX_ACTIVE_POLLS).get();
    const ts = now();
    let polled = 0;
    let expired = 0;
    for (const docSnap of snap.docs) {
      const data = docSnap.data();
      const uid = typeof data?.ownerUid === 'string' ? data.ownerUid : '';
      if (!uid) continue;
      if (typeof data.expiresAt !== 'number' || data.expiresAt <= ts) {
        await docSnap.ref.delete().catch(() => {});
        expired += 1;
        continue;
      }
      let creds;
      try {
        creds = protect.open(data.encrypted, aad(uid));
      } catch {
        await docSnap.ref.delete().catch(() => {});
        expired += 1;
        continue;
      }
      try {
        const [meta, deviceStatus] = await Promise.all([
          smartthings.device(creds.pat, creds.deviceId),
          smartthings.status(creds.pat, creds.deviceId),
        ]);
        const { rawHistory } = await fetchPatHistoryRaw(smartthings, creds.pat, creds.deviceId, {
          locationId: typeof meta?.locationId === 'string' ? meta.locationId : '',
          limit: 60,
          maxPages: 1,
        });
        const compId = creds.componentId || 'main';
        const checkedAt = now();
        const obs = meterObservation(deviceStatus, checkedAt, compId);
        const samples = [
          ...collectPatPowerWatts(rawHistory, { componentId: compId, nowMs: checkedAt }),
          ...(obs.reading ? [obs.reading.watts] : []),
        ];
        const { thresholdWatts } = computeRelativeCookThreshold(samples);
        const evaluated = meterSignal(obs, { threshold: thresholdWatts });
        const signal = {
          deviceLabel: safeDevice(meta).label || creds.deviceLabel || '스마트 플러그',
          deviceKind: classifyKind(meta),
          cooking: evaluated.reading ? evaluated.reading.cooking : null,
          measuredAt: evaluated.reading?.measuredAt ?? evaluated.energy?.measuredAt ?? null,
          checkedAt,
          hasPowerData: Boolean(evaluated.reading || evaluated.energy),
          source: 'pat',
        };
        const historyEntries = extractPatPowerHistoryEntries(rawHistory, { componentId: compId, nowMs: checkedAt, source: 'pat', threshold: thresholdWatts });
        const written = await pilotStore.write(uid, signal, historyEntries);
        polled += 1;
        if (onPolled) await onPolled(uid, written).catch(() => {});
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          await docSnap.ref.delete().catch(() => {});
          expired += 1;
          if (sendPushToUser) {
            await sendPushToUser(uid, {
              title: 'SmartThings 토큰이 만료됐어요',
              body: '기기 연결 화면에서 새 토큰을 입력하면 자동 확인이 계속 이어져요.',
              tag: `bapmunna-pat-expired-${docSnap.id.slice(0, 12)}`,
              url: '/connect/',
              urgency: 'normal',
            }).catch(() => {});
          }
        }
      }
    }
    return { polled, expired };
  }

  return { save, remove, status, pollAll };
}
