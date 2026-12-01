/**
 * [EN] Unit tests for on-device SmartThings 24h Power meter screenshot pixel analysis,
 *      tooltip pointer rejection, KST time mapping, zero raw-watt output, and OWASP file checks.
 * [KR] SmartThings 24시간 전력 그래프 스크린샷 온디바이스 픽셀 분석, 툴팁 포인터 무시,
 *      KST 시각 역산, 원시 전력값 비포함, OWASP 파일 검증을 테스트합니다.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  analyzeSmartThingsGraphFile,
  analyzeSmartThingsGraphImageData,
  MAX_GRAPH_FILE_BYTES,
} from '@/lib/power/smartthings-graph-capture';

interface SyntheticBarSpec {
  /** Hour offset from the rightmost bar (0 = rightmost, 1 = 1 hour earlier, etc.) */
  hoursBeforeEnd: number;
  /** Bar wattage height relative to maxScaleWatts (used only to draw synthetic test pixels) */
  watts: number;
  /** Optional 3px tooltip vertical pointer line extending above the bar up to chartTop */
  withTooltipPointer?: boolean;
}

interface SyntheticGraphConfig {
  width?: number;
  height?: number;
  maxScaleWatts?: number;
  mode?: 'hatch' | 'gridlines' | 'bars-only';
  bars: SyntheticBarSpec[];
}

/**
 * [EN] Builds a synthetic RGBA screenshot matching SmartThings 24h Power meter geometry.
 * [KR] SmartThings 24시간 전력 그래프와 동일한 기하·색상 규격의 합성 RGBA 이미지를 생성합니다.
 */
function buildSyntheticGraph(cfg: SyntheticGraphConfig): { data: Uint8ClampedArray; width: number; height: number } {
  const width = cfg.width ?? 600;
  const height = cfg.height ?? 1000;
  const maxScale = cfg.maxScaleWatts ?? 600;
  const mode = cfg.mode ?? 'hatch';
  const data = new Uint8ClampedArray(width * height * 4).fill(255);

  const chartTop = Math.floor(height * 0.38);
  const chartBot = Math.floor(height * 0.62);
  const chartLeft = Math.floor(width * 0.1);
  const chartRight = Math.floor(width * 0.85);

  const setPx = (x: number, y: number, r: number, g: number, b: number) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const idx = (y * width + x) * 4;
    data[idx] = r;
    data[idx + 1] = g;
    data[idx + 2] = b;
    data[idx + 3] = 255;
  };

  if (mode === 'hatch') {
    for (let y = chartTop; y <= chartBot; y++) {
      for (let x = chartLeft; x <= chartRight; x++) {
        if ((x + y) % 8 < 2) setPx(x, y, 228, 228, 228);
      }
    }
  } else if (mode === 'gridlines') {
    for (const gy of [chartTop, Math.floor((chartTop + chartBot) / 2), chartBot]) {
      for (let x = chartLeft; x <= chartRight; x++) setPx(x, gy, 220, 220, 220);
    }
  }

  const pitch = 36;
  const barWidth = 16;
  const rightCenterX = chartRight - 20;
  const chartHeight = chartBot - chartTop;

  for (const bar of cfg.bars) {
    const cx = rightCenterX - bar.hoursBeforeEnd * pitch;
    const xStart = Math.round(cx - barWidth / 2);
    const xEnd = xStart + barWidth - 1;
    const ratio = Math.max(0, Math.min(1, bar.watts / maxScale));
    const barTop = Math.round(chartBot - ratio * chartHeight);

    for (let y = barTop; y <= chartBot; y++) {
      for (let x = xStart; x <= xEnd; x++) setPx(x, y, 60, 145, 235);
    }
    if (bar.withTooltipPointer) {
      const midX = Math.floor((xStart + xEnd) / 2);
      for (let y = chartTop + 2; y < barTop; y++) {
        for (let dx = -1; dx <= 1; dx++) setPx(midX + dx, y, 60, 145, 235);
      }
    }
  }
  return { data, width, height };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('analyzeSmartThingsGraphImageData', () => {
  it('500W 이상 막대만 취사로 판정하고, 툴팁 수직 포인터선(3px)으로 인한 오탐을 무시한다', () => {
    const img = buildSyntheticGraph({
      bars: [
        { hoursBeforeEnd: 5, watts: 560 },
        { hoursBeforeEnd: 4, watts: 380, withTooltipPointer: true },
        { hoursBeforeEnd: 3, watts: 120 },
        { hoursBeforeEnd: 1, watts: 510 },
        { hoursBeforeEnd: 0, watts: 90 },
      ],
    });

    const result = analyzeSmartThingsGraphImageData(img.data, img.width, img.height, {
      maxScaleWatts: 600,
      endDateKst: '2026-11-28',
      endHourKst: 14,
    });

    expect(result.barCount).toBe(5);
    expect(result.maxScaleWatts).toBe(600);
    expect(result.slots.map((s) => ({ date: s.date, clock: s.clock, cooking: s.cooking, band: s.band }))).toEqual([
      { date: '2026-11-28', clock: '09:00', cooking: true, band: 'high' },
      { date: '2026-11-28', clock: '10:00', cooking: false, band: 'mid' },
      { date: '2026-11-28', clock: '11:00', cooking: false, band: 'low' },
      { date: '2026-11-28', clock: '13:00', cooking: true, band: 'high' },
      { date: '2026-11-28', clock: '14:00', cooking: false, band: 'low' },
    ]);
    expect(result.cookSlots.map((s) => s.clock)).toEqual(['09:00', '13:00']);
    expect(JSON.stringify(result)).not.toMatch(/"(watts|estimatedWatts|kwh|voltage|current)"/i);
  });

  it('자정을 넘겨 역산할 때 전날 KST 날짜로 정확히 매핑하고 회색 가로 눈금선 폴백을 지원한다', () => {
    const img = buildSyntheticGraph({
      mode: 'gridlines',
      bars: [
        { hoursBeforeEnd: 3, watts: 540 },
        { hoursBeforeEnd: 1, watts: 340 },
        { hoursBeforeEnd: 0, watts: 120 },
      ],
    });

    const result = analyzeSmartThingsGraphImageData(img.data, img.width, img.height, {
      endDateKst: '2026-11-28',
      endHourKst: 1,
    });

    expect(result.slots.map((s) => ({ date: s.date, clock: s.clock, cooking: s.cooking, band: s.band }))).toEqual([
      { date: '2026-11-27', clock: '22:00', cooking: true, band: 'high' },
      { date: '2026-11-28', clock: '00:00', cooking: false, band: 'mid' },
      { date: '2026-11-28', clock: '01:00', cooking: false, band: 'low' },
    ]);
    expect(result.slots[0].measuredAt).toBe(Date.parse('2026-11-27T22:00:00+09:00'));
  });

  it('막대가 없거나 유효하지 않은 이미지 크기면 빈 결과를 안전하게 반환한다', () => {
    const blank = new Uint8ClampedArray(200 * 200 * 4).fill(255);
    expect(analyzeSmartThingsGraphImageData(blank, 200, 200)).toEqual({
      slots: [],
      cookSlots: [],
      barCount: 0,
      maxScaleWatts: 600,
    });
    expect(analyzeSmartThingsGraphImageData(new Uint8ClampedArray(0), 0, 0)).toEqual({
      slots: [],
      cookSlots: [],
      barCount: 0,
      maxScaleWatts: 600,
    });
  });

  it('800W 이상 스케일에서는 최소 700W 및 가정별 보온 기준선 대비 상대 상승폭으로 취사를 판정한다', () => {
    const lowIdleGraph = buildSyntheticGraph({
      maxScaleWatts: 1000,
      bars: [
        { hoursBeforeEnd: 3, watts: 80 },
        { hoursBeforeEnd: 2, watts: 550 },
        { hoursBeforeEnd: 1, watts: 820 },
        { hoursBeforeEnd: 0, watts: 90 },
      ],
    });
    const res1 = analyzeSmartThingsGraphImageData(lowIdleGraph.data, lowIdleGraph.width, lowIdleGraph.height, {
      maxScaleWatts: 1000,
      endDateKst: '2026-12-01',
      endHourKst: 12,
    });
    expect(res1.slots.map((s) => s.cooking)).toEqual([false, false, true, false]);

    const highIdleGraph = buildSyntheticGraph({
      maxScaleWatts: 1000,
      bars: [
        { hoursBeforeEnd: 3, watts: 300 },
        { hoursBeforeEnd: 2, watts: 710 },
        { hoursBeforeEnd: 1, watts: 860 },
        { hoursBeforeEnd: 0, watts: 290 },
      ],
    });
    const res2 = analyzeSmartThingsGraphImageData(highIdleGraph.data, highIdleGraph.width, highIdleGraph.height, {
      maxScaleWatts: 1000,
      endDateKst: '2026-12-01',
      endHourKst: 12,
    });
    expect(res2.slots.map((s) => s.cooking)).toEqual([false, false, true, false]);
  });
});

describe('analyzeSmartThingsGraphFile — OWASP 검증 및 캔버스 메모리 해제', () => {
  it('허용되지 않은 MIME 타입과 10MB 초과 파일을 거부한다', async () => {
    const badMime = new File(['<svg/>'], 'graph.svg', { type: 'image/svg+xml' });
    await expect(analyzeSmartThingsGraphFile(badMime)).rejects.toThrow(/PNG, JPEG, WEBP/);

    const emptyFile = new File([], 'empty.png', { type: 'image/png' });
    await expect(analyzeSmartThingsGraphFile(emptyFile)).rejects.toThrow(/10MB/);

    const oversized = { type: 'image/png', size: MAX_GRAPH_FILE_BYTES + 1, name: 'huge.png' } as File;
    await expect(analyzeSmartThingsGraphFile(oversized)).rejects.toThrow(/10MB/);
  });

  it('유효한 PNG 파일을 온디바이스 캔버스로 분석하고 직후 캔버스 크기를 0으로 해제한다', async () => {
    const img = buildSyntheticGraph({
      bars: [
        { hoursBeforeEnd: 1, watts: 550 },
        { hoursBeforeEnd: 0, watts: 80 },
      ],
    });
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({
        drawImage: vi.fn(),
        getImageData: vi.fn(() => ({ data: img.data })),
      })),
    };
    const closeSpy = vi.fn();
    vi.stubGlobal('document', { createElement: vi.fn(() => fakeCanvas) });
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: img.width, height: img.height, close: closeSpy })));

    const file = new File([new Uint8Array([137, 80, 78, 71])], 'smartthings.png', { type: 'image/png' });
    const result = await analyzeSmartThingsGraphFile(file, { endDateKst: '2026-11-28', endHourKst: 15 });

    expect(result.barCount).toBe(2);
    expect(result.cookSlots.map((s) => s.clock)).toEqual(['14:00']);
    expect(fakeCanvas.width).toBe(0);
    expect(fakeCanvas.height).toBe(0);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });
});
