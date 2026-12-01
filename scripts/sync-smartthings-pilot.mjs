#!/usr/bin/env node
/**
 * [EN] Local Mac SmartThings CLI -> Cloud Run threshold-only pilot sync daemon.
 *      Reads the household's real powerMeter plug via the official `smartthings` CLI,
 *      evaluates the household-relative cooking threshold (>= 700W floor, dropping all raw watts/kWh),
 *      and posts only the sanitized summary to Cloud Run using a Secret Manager key.
 * [KR] 맥의 공식 SmartThings CLI에서 실물 전력 플러그를 읽어 가정별 상대 전력 기준(최소 700W)만 로컬 판정한 뒤,
 *      원시 전력값(W/kWh)을 완전히 제거한 요약 상태만 Cloud Run 파일럿 엔드포인트로 동기화합니다.
 */
import { execFile } from 'node:child_process';
import { parseArgs, promisify } from 'node:util';
import { createCliSmartThingsClient, normalizeCliProfile } from '../server/smartthings/cli-provider.mjs';
import { computeRelativeCookThreshold, isCookingPower, meterSignal, RELATIVE_COOK_MIN_WATTS } from '../server/smartthings/cooking-signal.mjs';
import { classifyDeviceKind, resolveMeterComponents, selectMeterComponent } from '../server/smartthings/pat-bridge.mjs';
import { meterObservation, safeDevice } from '../server/smartthings/smartthings.mjs';

const execFileAsync = promisify(execFile);
const DEFAULT_ORIGIN = 'https://warming-up-bapmunna.web.app';
const DEFAULT_PROJECT = 'warming-up-bapmunna';
const DEFAULT_SECRET_NAME = 'SMARTTHINGS_PILOT_SYNC_KEY';

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    uid: { type: 'string' },
    device: { type: 'string' },
    profile: { type: 'string' },
    origin: { type: 'string', default: DEFAULT_ORIGIN },
    interval: { type: 'string', default: '60' },
    once: { type: 'boolean', default: false },
    backfill: { type: 'boolean', default: false },
  },
});

const targetEmail = (values.email || process.env.PILOT_SYNC_EMAIL || '').trim();
const targetUid = (values.uid || process.env.PILOT_SYNC_UID || '').trim();
const preferredDevice = (values.device || process.env.PILOT_SYNC_DEVICE || '').trim();
const origin = (values.origin || DEFAULT_ORIGIN).replace(/\/+$/, '');
const intervalSec = Math.max(15, Number.parseInt(values.interval || '60', 10) || 60);

let cliProfile = '';
try {
  cliProfile = normalizeCliProfile(values.profile || process.env.PILOT_SYNC_PROFILE || '');
} catch {
  console.error('❌ --profile 값은 영문·숫자로 시작하는 1~40자(영문/숫자/_/-)만 허용됩니다.');
  process.exit(1);
}
const logPrefix = cliProfile ? `[pilot-sync:${cliProfile}]` : '[pilot-sync]';

if (!targetEmail && !targetUid) {
  console.error('❌ 동기화 대상 계정(--email 또는 --uid / PILOT_SYNC_EMAIL)을 지정해 주세요.');
  process.exit(1);
}

async function loadSyncKey() {
  const fromEnv = (process.env.SMARTTHINGS_PILOT_SYNC_KEY || '').trim();
  if (fromEnv) return fromEnv;
  const gcloudBin = process.env.GCLOUD_BIN || 'gcloud';
  const { stdout } = await execFileAsync(
    gcloudBin,
    ['secrets', 'versions', 'access', 'latest', `--secret=${DEFAULT_SECRET_NAME}`, `--project=${DEFAULT_PROJECT}`],
    { timeout: 20_000, maxBuffer: 64 * 1024 },
  );
  const key = stdout.trim();
  if (!key) throw new Error('Secret Manager에서 동기화 키를 읽지 못했습니다.');
  return key;
}

function pickPlug(rawDevices) {
  const candidates = (Array.isArray(rawDevices) ? rawDevices : [])
    .filter((item) => item && typeof item.deviceId === 'string')
    .map((item) => ({ raw: item, summary: safeDevice(item), kind: classifyDeviceKind(item) }))
    .filter((entry) => entry.summary.power);
  if (preferredDevice) {
    const q = preferredDevice.toLowerCase();
    const matched = candidates.find(
      (entry) => entry.summary.id.toLowerCase() === q || entry.summary.label.toLowerCase().includes(q),
    );
    if (!matched) {
      const names = candidates.map((c) => c.summary.label).join(', ') || '(없음)';
      throw new Error(`지정한 플러그("${preferredDevice}")를 찾지 못했습니다. 현재 계정 기기: ${names}`);
    }
    return matched;
  }
  return candidates.find((entry) => entry.kind === 'recognized') ?? candidates[0] ?? null;
}

async function postSyncPayload(syncKey, payload) {
  const res = await fetch(`${origin}/api/smartthings/pilot/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Pilot-Sync-Key': syncKey },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} ${errText.slice(0, 120)}`);
  }
}

let cachedRelativeThreshold = RELATIVE_COOK_MIN_WATTS;

/**
 * [EN] Backfills recent SmartThings powerMeter history events using household-relative thresholds (zero raw watts sent).
 * [KR] 최근 SmartThings powerMeter 이력을 가정별 상대 전력 기준(최소 700W)으로 판정해 원시 전력값 없이 보강합니다.
 */
async function backfillHistory(cli, syncKey, chosen) {
  const items = await cli.history(chosen.summary.id, 120);
  const rawPower = items
    .filter((e) => (e?.capability === 'powerMeter' || e?.attribute === 'power') && typeof e?.value === 'number' && typeof e?.time === 'string')
    .map((e) => ({ at: Date.parse(e.time), watts: e.value }))
    .filter((e) => Number.isSafeInteger(e.at) && e.at > 0 && Number.isFinite(e.watts) && e.watts >= 0)
    .sort((a, b) => a.at - b.at);
  const { thresholdWatts } = computeRelativeCookThreshold(rawPower.map((e) => e.watts));
  cachedRelativeThreshold = thresholdWatts;
  const powerEvents = rawPower.map((e) => ({ at: e.at, cooking: isCookingPower(e.watts, thresholdWatts) }));

  let sent = 0;
  let cookCount = 0;
  for (const item of powerEvents) {
    await postSyncPayload(syncKey, {
      ...(targetUid ? { uid: targetUid } : { email: targetEmail }),
      deviceLabel: chosen.summary.label,
      deviceKind: chosen.kind,
      cooking: item.cooking,
      measuredAt: item.at,
      checkedAt: item.at,
      hasPowerData: true,
    });
    sent += 1;
    if (item.cooking) cookCount += 1;
  }
  console.log(`${logPrefix} 과거 이력 백필 완료 · ${chosen.summary.label} · ${sent}건 반영 (취사 판정 ${cookCount}건)`);
}

async function syncOnce(cli, syncKey, runBackfill = false) {
  const chosen = pickPlug(await cli.devices());
  if (!chosen) {
    console.log(`${logPrefix} ${new Date().toISOString()} 전력 측정(powerMeter) 플러그를 찾지 못했습니다.`);
    return;
  }
  if (runBackfill) await backfillHistory(cli, syncKey, chosen);

  const [meta, status] = await Promise.all([cli.device('', chosen.summary.id), cli.status('', chosen.summary.id)]);
  const componentId = selectMeterComponent(resolveMeterComponents(meta), '');
  const checkedAt = Date.now();
  const obs = meterObservation(status, checkedAt, componentId);
  const evaluated = meterSignal(obs, { threshold: cachedRelativeThreshold });
  const summary = safeDevice(meta);
  const payload = {
    ...(targetUid ? { uid: targetUid } : { email: targetEmail }),
    deviceLabel: summary.label,
    deviceKind: classifyDeviceKind(meta),
    cooking: evaluated.reading ? evaluated.reading.cooking : null,
    measuredAt: evaluated.reading?.measuredAt ?? evaluated.energy?.measuredAt ?? null,
    checkedAt,
    hasPowerData: Boolean(evaluated.reading || evaluated.energy),
  };
  await postSyncPayload(syncKey, payload);
  const timeStr = new Date(checkedAt).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul' });
  console.log(`${logPrefix} ${timeStr} 동기화 완료 · ${payload.deviceLabel} (${payload.deviceKind}) · cooking=${String(payload.cooking)}`);
}

async function main() {
  const syncKey = await loadSyncKey();
  const cli = createCliSmartThingsClient({ profile: cliProfile });
  await syncOnce(cli, syncKey, values.backfill);
  if (values.once) return;
  console.log(`${logPrefix} ${intervalSec}초 간격 자동 동기화 시작 (${origin})`);
  setInterval(() => {
    void syncOnce(cli, syncKey, false).catch((err) => {
      console.error(`${logPrefix} 동기화 재시도 대기:`, err instanceof Error ? err.message : 'unknown_error');
    });
  }, intervalSec * 1000);
}

main().catch((err) => {
  console.error(`${logPrefix} 실행 실패:`, err instanceof Error ? err.message : 'unknown_error');
  process.exit(1);
});
