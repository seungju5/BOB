/**
 * [EN] Unit tests for the 35-day permanent pilot cooking ledger: proves standby polls beyond
 *      the 180-entry rolling buffer never evict earlier confirmed meals or observed dates.
 * [KR] 35일 영구 취사 원장 단위 테스트: 180건 버퍼를 초과하는 대기 폴링이 누적되어도
 *      과거 확정 식사(토요일 아침 등)와 관측 일자가 절대 지워지지 않음을 검증합니다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPilotLedger, extractConfirmedCookEvents, mergeCookEvents } from '../pilot-ledger.mjs';

const MAX_HISTORY_ENTRIES = 180;

test('buildPilotLedger preserves Saturday breakfast cookEvent and observedDays after 220 standby polls', () => {
  const satBreakfastMs = Date.parse('2026-11-27T22:00:00.000Z'); // 2026-11-28 07:00 KST
  const satNoonMs = Date.parse('2026-11-28T03:00:00.000Z'); // 2026-11-28 12:00 KST
  const captureHistory = [
    { measuredAt: satBreakfastMs, checkedAt: satNoonMs, cooking: true, hasPowerData: true, source: 'graph-capture' },
  ];
  let saved = {
    history: captureHistory.slice(-MAX_HISTORY_ENTRIES),
    ...buildPilotLedger(null, false, captureHistory, satNoonMs),
  };

  // Push 220 (> MAX_HISTORY_ENTRIES=180) subsequent standby polls into Sunday 2026-11-29
  const sunStartMs = Date.parse('2026-11-28T18:00:00.000Z'); // 2026-11-29 03:00 KST
  for (let i = 0; i < MAX_HISTORY_ENTRIES + 40; i++) {
    const ts = sunStartMs + i * 2 * 60_000;
    const entry = {
      cooking: false,
      measuredAt: ts,
      checkedAt: ts + 5_000,
      hasPowerData: true,
      source: 'cli-sync',
    };
    const untrimmed = [...saved.history, entry];
    saved = {
      history: untrimmed.slice(-MAX_HISTORY_ENTRIES),
      ...buildPilotLedger(saved, true, untrimmed, ts + 5_000),
    };
  }

  assert.equal(saved.history.length, MAX_HISTORY_ENTRIES);
  assert.equal(saved.cookEvents.length, 1);
  assert.deepEqual(saved.cookEvents[0], { at: satBreakfastMs, source: 'graph-capture' });
  assert.ok(saved.observedDays.includes('2026-11-28'));
  assert.ok(saved.observedDays.includes('2026-11-29'));
});

test('extractConfirmedCookEvents ignores single keep-warm pulses and merges 10-minute cook runs', () => {
  const t0 = Date.parse('2026-11-28T23:00:00.000Z'); // 2026-11-29 08:00 KST
  const events = extractConfirmedCookEvents([
    { measuredAt: t0, checkedAt: t0, cooking: true, hasPowerData: true, source: 'cli-sync' },
    { measuredAt: t0 + 120_000, checkedAt: t0 + 120_000, cooking: false, hasPowerData: true, source: 'cli-sync' }, // single pulse -> ignored
    { measuredAt: t0 + 600_000, checkedAt: t0 + 600_000, cooking: true, hasPowerData: true, source: 'cli-sync' },
    { measuredAt: t0 + 720_000, checkedAt: t0 + 720_000, cooking: true, hasPowerData: true, source: 'cli-sync' }, // consecutive -> confirmed
    { measuredAt: t0 + 900_000, checkedAt: t0 + 900_000, cooking: true, hasPowerData: true, source: 'cli-sync' }, // same 10m run -> merged
  ]);
  assert.equal(events.length, 1);
  assert.equal(events[0].at, t0 + 600_000);
});

test('mergeCookEvents prunes entries older than 35 days and retains recent ones', () => {
  const nowMs = Date.parse('2026-11-29T12:00:00.000Z');
  const oldMs = nowMs - 40 * 24 * 60 * 60_000;
  const recentMs = nowMs - 2 * 24 * 60 * 60_000;
  const merged = mergeCookEvents([{ at: oldMs, source: 'cli-sync' }], [{ at: recentMs, source: 'graph-capture' }], nowMs);
  assert.deepEqual(merged, [{ at: recentMs, source: 'graph-capture' }]);
});
