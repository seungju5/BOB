/**
 * [EN] Server-side evaluation of consecutive missed meals, fasting hours, emergency hours,
 *      and device-offline alerts from the 35-day threshold-only pilot ledger.
 *      Dispatches deduplicated background Web Push alerts once per active condition episode.
 * [KR] 35일 영구 취사 원장을 기준으로 연속 결식·공복·위험·기기 미수신 알림을 서버에서 자동 판정하고,
 *      동일 상황 중복 발송 없이 보호자 잠금화면 Web Push를 1회 발송하는 모듈입니다.
 */
import { hash } from './security.mjs';
import { kstDateOf, normalizeCookEvents, normalizeObservedDays } from './pilot-ledger.mjs';

const KST_OFFSET_MS = 9 * 3_600_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const DEVICE_OFFLINE_HOURS = 2;
const RELATION_LABELS = { mother: '어머니', father: '아버지', parents: '부모님', other: '어르신' };
const DEFAULT_WINDOWS = [
  { slot: 'breakfast', start: '06:00', end: '10:30' },
  { slot: 'lunch', start: '11:00', end: '15:00' },
  { slot: 'dinner', start: '17:00', end: '21:30' },
];
const ALERT_ORDER = ['emergency', 'fasting', 'missed_meals', 'device_offline'];

function parseKstDateTime(dateStr, hhmm) {
  return Date.parse(`${dateStr}T${hhmm}:00+09:00`);
}

function addKstDays(dateStr, delta) {
  return new Date(Date.parse(`${dateStr}T00:00:00Z`) + delta * DAY_MS).toISOString().slice(0, 10);
}

/**
 * [EN] Resolves meal slots for one KST date from confirmed cooking timestamps (no raw watts).
 * [KR] 확정 취사 시각 목록을 기준으로 특정 KST 날짜의 끼니 슬롯(확인·미확인·대기)을 계산합니다.
 */
export function resolveServerMealSlots({ date, windows, cookTimes, nowMs }) {
  return windows.map((w) => {
    const startMs = parseKstDateTime(date, w.start);
    const endMs = parseKstDateTime(date, w.end);
    const hit = cookTimes.some((at) => at >= startMs && at <= endMs);
    if (hit) return { date, slot: w.slot, status: 'confirmed' };
    if (nowMs <= endMs) return { date, slot: w.slot, status: 'pending' };
    return { date, slot: w.slot, status: 'unconfirmed' };
  });
}

/**
 * [EN] Counts consecutive unconfirmed meal slots scanning backwards (skipping pending).
 * [KR] 최근 슬롯부터 거슬러 올라가며 대기 중(pending)을 건너뛴 연속 미확인 끼니 수를 셉니다.
 */
export function countConsecutiveMissed(slots) {
  let count = 0;
  for (let i = slots.length - 1; i >= 0; i--) {
    if (slots[i].status === 'pending') continue;
    if (slots[i].status !== 'unconfirmed') break;
    count += 1;
  }
  return count;
}

/**
 * [EN] Evaluates active alerts for a household from persisted cookEvents, observedDays, and settings.
 * [KR] 저장된 취사 원장과 보호자 알림 기준 설정으로 현재 활성 알림(결식·공복·위험·기기 미수신)을 판정합니다.
 */
export function evaluateHouseholdPilotAlerts({ record, settings, household, nowMs }) {
  if (!record?.signal) return { active: [], missedCount: 0, elapsedHours: null, relation: '어르신' };
  const windows = Array.isArray(settings?.windows) && settings.windows.length > 0 ? settings.windows : DEFAULT_WINDOWS;
  const missedThreshold = Number.isInteger(settings?.missedMealsThreshold) ? settings.missedMealsThreshold : 3;
  const fastingHours = Number.isInteger(settings?.fastingHours) ? settings.fastingHours : 48;
  const emergencyHours = Number.isInteger(settings?.emergencyHours) ? settings.emergencyHours : 72;
  const relation = (typeof settings?.relationLabel === 'string' && settings.relationLabel.trim())
    || RELATION_LABELS[household?.relation] || '어르신';

  const cookEvents = normalizeCookEvents(record.cookEvents);
  const cookTimes = cookEvents.map((e) => e.at).sort((a, b) => a - b);
  const today = kstDateOf(nowMs);
  const dateSet = new Set([today, ...normalizeObservedDays(record.observedDays), ...cookTimes.map((t) => kstDateOf(t))]);
  const dates = Array.from(dateSet).filter((d) => d >= addKstDays(today, -7) && d <= today).sort();

  const slots = [];
  for (const date of dates) slots.push(...resolveServerMealSlots({ date, windows, cookTimes, nowMs }));

  const lastCheckedAt = typeof record.signal.checkedAt === 'number' ? record.signal.checkedAt : null;
  const isVirtual = record.signal.deviceKind === 'virtual';
  const offline = isVirtual || !lastCheckedAt || nowMs - lastCheckedAt >= DEVICE_OFFLINE_HOURS * HOUR_MS;
  const missedCount = countConsecutiveMissed(slots);
  const lastCookAt = cookTimes.length > 0 ? cookTimes[cookTimes.length - 1] : null;
  const elapsedHours = lastCookAt !== null ? Math.floor((nowMs - lastCookAt) / HOUR_MS) : null;

  const active = [];
  if (offline) {
    active.push({ type: 'device_offline', episodeKey: `offline:${today}` });
  } else {
    const lastEnded = [...slots].reverse().find((s) => s.status !== 'pending');
    const slotKey = lastEnded ? `${lastEnded.date}:${lastEnded.slot}` : today;
    if (elapsedHours !== null && elapsedHours >= emergencyHours) {
      active.push({ type: 'emergency', episodeKey: `emergency:${lastCookAt}` });
    }
    if (elapsedHours !== null && elapsedHours >= fastingHours) {
      active.push({ type: 'fasting', episodeKey: `fasting:${lastCookAt}` });
    }
    if (missedCount >= missedThreshold) {
      active.push({ type: 'missed_meals', episodeKey: `missed:${lastCookAt ?? 'none'}:${slotKey}` });
    }
  }
  return { active, missedCount, elapsedHours, relation, thresholds: { missedThreshold, fastingHours, emergencyHours } };
}

/**
 * [EN] Formats a guardian lock-screen Web Push payload for one evaluated alert type.
 * [KR] 판정된 알림 유형에 맞는 보호자 잠금화면 Web Push 메시지(제목·본문·이동 경로)를 생성합니다.
 */
export function buildAlertPushPayload(type, evalResult) {
  const { relation, missedCount, thresholds } = evalResult;
  const tag = `bapmunna-${type}-${evalResult.episodeKey || 'now'}`;
  if (type === 'emergency') {
    return {
      title: `[긴급] ${relation} ${thresholds.emergencyHours}시간째 소식이 없어요`,
      body: '눌러서 바로 안부 전화나 문자를 확인해 주세요.',
      tag, url: '/alerts/?from=push', urgency: 'high',
    };
  }
  if (type === 'fasting') {
    return {
      title: `${thresholds.fastingHours}시간 넘게 밥솥 소식이 없어요`,
      body: `${relation}께 안부 전화 한 통 드려 보세요.`,
      tag, url: '/alerts/?from=push', urgency: 'high',
    };
  }
  if (type === 'missed_meals') {
    return {
      title: `${relation} 식사 소식이 ${missedCount}끼째 없어요`,
      body: '눌러서 바로 안부 전화나 문자를 보낼 수 있어요.',
      tag, url: '/alerts/?from=push', urgency: 'high',
    };
  }
  return {
    title: '밥솥 플러그 연결을 확인해 주세요',
    body: '플러그 수신이 2시간 이상 끊겼어요. 와이파이나 전원을 확인해 주세요.',
    tag, url: '/alerts/?from=push', urgency: 'normal',
  };
}

/**
 * [EN] Iterates over active pilot household entries and runs alert evaluation/dispatch for each.
 * [KR] 활성 파일럿 가구 목록을 순회하며 각 가구의 알림 판정과 잠금화면 푸시 발송을 실행합니다.
 */
export async function runScheduledCheck(entries, evaluateAndNotify) {
  let checked = 0;
  let notified = 0;
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry?.uid || !entry?.record?.signal) continue;
    checked += 1;
    try {
      const result = await evaluateAndNotify(entry.uid, entry.record);
      if (Array.isArray(result?.sent) && result.sent.length > 0) notified += 1;
    } catch {
      // Isolate per-household errors without leaking account identifiers
    }
  }
  return { checked, notified };
}

/**
 * [EN] Evaluates household alerts after a pilot sync or scheduled sweep and sends deduplicated lock-screen Web Pushes.
 * [KR] 파일럿 동기화 직후 또는 정기 배치 점검 시 가구 알림을 판정하고 미발송 활성 알림에 대해 잠금화면 Web Push를 1회 발송합니다.
 */
export function createPilotAlertDispatcher({ db, sendPushToUser, now = () => Date.now() }) {
  const stateCol = () => db.collection('bapmunnaPilotAlertState');
  async function evaluateAndNotify(uid, record) {
    if (!uid || !record?.signal || !sendPushToUser) return { sent: [] };
    const [settingsSnap, householdSnap, stateSnap] = await Promise.all([
      db.doc(`bapmunnaAccounts/${uid}/preferences/settings`).get(),
      db.doc(`bapmunnaAccounts/${uid}/preferences/household`).get(),
      stateCol().doc(hash(uid)).get(),
    ]);
    const settings = settingsSnap.exists ? settingsSnap.data() : null;
    if (settings && settings.preparationAcknowledged === false) return { sent: [] };
    const household = householdSnap.exists ? householdSnap.data() : null;
    const prevState = stateSnap.exists ? stateSnap.data() || {} : {};
    const prevSent = typeof prevState.sentEpisodes === 'object' && prevState.sentEpisodes ? { ...prevState.sentEpisodes } : {};

    const evalResult = evaluateHouseholdPilotAlerts({ record, settings, household, nowMs: now() });
    const activeByType = new Map(evalResult.active.map((a) => [a.type, a.episodeKey]));
    const nextSent = {};
    const sent = [];

    for (const type of ALERT_ORDER) {
      const episodeKey = activeByType.get(type);
      if (!episodeKey) continue; // Condition resolved -> clear episode so future alerts can fire again
      if (prevSent[type] === episodeKey) {
        nextSent[type] = episodeKey;
        continue;
      }
      const payload = buildAlertPushPayload(type, { ...evalResult, episodeKey });
      const delivery = await sendPushToUser(uid, payload);
      if (delivery.sent > 0) {
        nextSent[type] = episodeKey;
        sent.push(type);
      }
    }

    await stateCol().doc(hash(uid)).set({ sentEpisodes: nextSent, updatedAt: now() });
    return { sent, active: evalResult.active.map((a) => a.type) };
  }
  evaluateAndNotify.checkAll = async (listActive) => {
    const entries = typeof listActive === 'function' ? await listActive() : [];
    return runScheduledCheck(entries, evaluateAndNotify);
  };
  return evaluateAndNotify;
}
