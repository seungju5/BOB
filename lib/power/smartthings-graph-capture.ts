/**
 * [EN] On-device Canvas RGBA analyzer for SmartThings "Power meter (24 hours)" screenshots.
 *      Extracts hourly cooking slots (>= 500W on 600W hourly-avg scale, >= 700W on >= 800W scale)
 *      locally with zero upload and zero raw W returned.
 * [KR] SmartThings 앱 "Power meter (24 hours)" 스크린샷을 브라우저 온디바이스(Canvas RGBA)에서
 *      분석해 상대 전력 기준 시간대별 취사 여부를 추출합니다. 서버 업로드 및 원시 전력값(W) 반환 0%.
 */
import { DETECTION } from '@/config/detection';
import { HOUR_MS, kstDate, kstDateTime, kstTime } from '@/lib/judge/time';

export const DEFAULT_GRAPH_MAX_SCALE_WATTS = 600;
export const MAX_GRAPH_FILE_BYTES = 10 * 1024 * 1024;
const MID_BAND_MIN_WATTS = 300;
const MIN_BAR_WIDTH_PX = 5;
const MIN_CHART_SPAN_PX = 10;
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export interface GraphCaptureOptions { maxScaleWatts?: number; endDateKst?: string; endHourKst?: number }
export interface GraphCaptureSlot { measuredAt: number; date: string; clock: string; cooking: boolean; band: 'high' | 'mid' | 'low' }
export interface GraphCaptureResult { slots: GraphCaptureSlot[]; cookSlots: GraphCaptureSlot[]; barCount: number; maxScaleWatts: number }
interface ChartBounds { top: number; bot: number }
interface DetectedBar { centerX: number; cooking: boolean; band: GraphCaptureSlot['band'] }

const isGrayPixel = (r: number, g: number, b: number, minR: number): boolean =>
  r >= minR && r <= 247 && Math.abs(r - g) <= 5 && Math.abs(g - b) <= 5;
const isBlueBarPixel = (r: number, g: number, b: number): boolean =>
  b > 155 && b - r > 20 && b - g >= 0;

/**
 * [EN] Locates vertical chart bounds from the left gray hatched block, falling back to gridlines or bars.
 * [KR] 좌측 회색 빗금 최장 연속 구간으로 차트 상·하단(Y)을 확정하고, 없으면 눈금선·파란 막대로 폴백합니다.
 */
function findChartBounds(data: Uint8ClampedArray, w: number, h: number, top: number, bot: number, left: number, right: number): ChartBounds | null {
  const hLeft = Math.floor(w * 0.08);
  const hRight = Math.min(w - 1, Math.floor(w * 0.55));
  const hSpan = Math.max(1, hRight - hLeft + 1);
  let bestTop = -1, bestBot = -1, curTop = -1;

  for (let y = top; y <= bot; y++) {
    let gray = 0;
    const base = y * w * 4;
    for (let x = hLeft; x <= hRight; x++) {
      const i = base + x * 4;
      if (isGrayPixel(data[i], data[i + 1], data[i + 2], 200)) gray++;
    }
    if (gray / hSpan >= 0.06) {
      if (curTop === -1) curTop = y;
      if (y - curTop > bestBot - bestTop) { bestTop = curTop; bestBot = y; }
    } else curTop = -1;
  }
  if (bestTop !== -1 && bestBot - bestTop + 1 >= MIN_CHART_SPAN_PX) return { top: bestTop, bot: bestBot };

  const span = Math.max(1, right - left + 1);
  let firstGrid = -1, lastGrid = -1, minBlue = h, maxBlue = -1;
  for (let y = top; y <= bot; y++) {
    let grid = 0;
    const base = y * w * 4;
    for (let x = left; x <= right; x++) {
      const i = base + x * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (isGrayPixel(r, g, b, 195)) grid++;
      if (isBlueBarPixel(r, g, b)) {
        if (y < minBlue) minBlue = y;
        if (y > maxBlue) maxBlue = y;
      }
    }
    if (grid / span >= 0.35) {
      if (firstGrid === -1) firstGrid = y;
      lastGrid = y;
    }
  }
  if (firstGrid !== -1 && lastGrid - firstGrid >= MIN_CHART_SPAN_PX) return { top: firstGrid, bot: lastGrid };
  return maxBlue - minBlue >= MIN_BAR_WIDTH_PX ? { top: minBlue, bot: maxBlue } : null;
}

/**
 * [EN] Extracts blue bar columns (>= 5px) and classifies cooking bars while ignoring 2-4px pointer lines.
 * [KR] 폭 5px 이상 파란 막대 그룹을 추출하고, 툴팁 수직 포인터선(2~4px)을 무시해 취사 여부와 구간을 판정합니다.
 */
function extractBars(data: Uint8ClampedArray, w: number, bounds: ChartBounds, left: number, right: number, maxScaleWatts: number): DetectedBar[] {
  const groups: Array<{ xStart: number; xEnd: number }> = [];
  let runStart = -1;

  for (let x = left; x <= right; x++) {
    let colBlue = 0;
    for (let y = bounds.top; y <= bounds.bot; y++) {
      const i = (y * w + x) * 4;
      if (isBlueBarPixel(data[i], data[i + 1], data[i + 2])) colBlue++;
    }
    if (colBlue >= 2) {
      if (runStart === -1) runStart = x;
    } else if (runStart !== -1) {
      if (x - runStart >= MIN_BAR_WIDTH_PX) groups.push({ xStart: runStart, xEnd: x - 1 });
      runStart = -1;
    }
  }
  if (runStart !== -1 && right - runStart + 1 >= MIN_BAR_WIDTH_PX) groups.push({ xStart: runStart, xEnd: right });

  const chartHeight = Math.max(1, bounds.bot - bounds.top);
  const rawBars: Array<{ centerX: number; estimatedWatts: number }> = [];
  for (const { xStart, xEnd } of groups) {
    const bw = xEnd - xStart + 1;
    const minRowBlue = Math.min(bw, Math.max(6, Math.floor(bw * 0.55)));
    let barTop = -1;
    for (let y = bounds.top; y <= bounds.bot; y++) {
      let rowBlue = 0;
      const base = y * w * 4;
      for (let x = xStart; x <= xEnd; x++) {
        const i = base + x * 4;
        if (isBlueBarPixel(data[i], data[i + 1], data[i + 2])) rowBlue++;
      }
      if (rowBlue >= minRowBlue) { barTop = y; break; }
    }
    if (barTop === -1) continue;
    const ratio = Math.max(0, Math.min(1, (bounds.bot - barTop) / chartHeight));
    rawBars.push({ centerX: (xStart + xEnd) / 2, estimatedWatts: ratio * maxScaleWatts });
  }
  // [EN] Relative bar classification: high-scale graphs (>=800W) require >=700W + rise above calm baseline;
  //      600W hourly-average graphs require >=500W + rise above calm baseline. All watt estimates stay ephemeral.
  // [KR] 상대 전력 판별: 800W 이상 그래프는 최소 700W+기준선 대비 상승, 600W 시간평균 그래프는 최소 500W+상승으로 판정합니다.
  const floorWatts = maxScaleWatts >= 800 ? Math.max(700, DETECTION.COOK_MIN_WATTS) : Math.min(500, DETECTION.COOK_MIN_WATTS);
  const calm = rawBars.map((b) => b.estimatedWatts).filter((w) => w < floorWatts).sort((a, b) => a - b);
  const baseline = calm.length > 0 ? calm[Math.floor((calm.length - 1) / 2)] : 60;
  const delta = maxScaleWatts >= 800 ? 350 : 280;
  const relativeThreshold = Math.max(floorWatts, baseline * 2.5, baseline + delta);
  return rawBars.map(({ centerX, estimatedWatts }) => {
    const cooking = estimatedWatts >= relativeThreshold;
    const band: GraphCaptureSlot['band'] = cooking ? 'high' : estimatedWatts >= MID_BAND_MIN_WATTS ? 'mid' : 'low';
    return { centerX, cooking, band };
  });
}

/**
 * [EN] Analyzes RGBA image pixels of a SmartThings 24h Power meter graph on-device (zero raw W returned).
 * [KR] SmartThings 24시간 전력 그래프 RGBA 픽셀을 분석해 원시 전력값 없는 시간대별 취사 슬롯을 반환합니다.
 */
export function analyzeSmartThingsGraphImageData(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options?: GraphCaptureOptions,
): GraphCaptureResult {
  const maxScaleWatts =
    typeof options?.maxScaleWatts === 'number' && Number.isFinite(options.maxScaleWatts) && options.maxScaleWatts > 0
      ? options.maxScaleWatts
      : DEFAULT_GRAPH_MAX_SCALE_WATTS;

  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    return { slots: [], cookSlots: [], barCount: 0, maxScaleWatts };
  }

  const sTop = Math.floor(height * 0.3);
  const sBot = Math.min(height - 1, Math.floor(height * 0.7));
  const sLeft = Math.floor(width * 0.05);
  const sRight = Math.min(width - 1, Math.floor(width * 0.9));
  const bounds = findChartBounds(data, width, height, sTop, sBot, sLeft, sRight);
  if (!bounds) return { slots: [], cookSlots: [], barCount: 0, maxScaleWatts };

  const bars = extractBars(data, width, bounds, sLeft, sRight, maxScaleWatts);
  if (bars.length === 0) return { slots: [], cookSlots: [], barCount: 0, maxScaleWatts };

  const now = new Date();
  const dateStr = options?.endDateKst && /^\d{4}-\d{2}-\d{2}$/.test(options.endDateKst) ? options.endDateKst : kstDate(now);
  const rawHour =
    typeof options?.endHourKst === 'number' && Number.isFinite(options.endHourKst)
      ? Math.floor(options.endHourKst)
      : Number(kstTime(now).slice(0, 2));
  const endHour = Math.max(0, Math.min(23, rawHour));
  const endMs = kstDateTime(dateStr, `${String(endHour).padStart(2, '0')}:00`).getTime();

  const diffs = bars.slice(1).map((b, i) => b.centerX - bars[i].centerX).filter((g) => g > 0).sort((a, b) => a - b);
  const pitch = diffs.length > 0 ? Math.max(1, diffs[Math.floor((diffs.length - 1) / 2)]) : 1;
  const lastX = bars[bars.length - 1].centerX;

  const slots: GraphCaptureSlot[] = bars.map((bar) => {
    const hoursBefore = bars.length === 1 ? 0 : Math.max(0, Math.round((lastX - bar.centerX) / pitch));
    const measuredAt = endMs - hoursBefore * HOUR_MS;
    const d = new Date(measuredAt);
    return { measuredAt, date: kstDate(d), clock: kstTime(d), cooking: bar.cooking, band: bar.band };
  });

  return { slots, cookSlots: slots.filter((s) => s.cooking), barCount: slots.length, maxScaleWatts };
}

/**
 * [EN] Renders a decoded image onto an ephemeral 2D canvas, reads RGBA pixels, and zeroes canvas memory.
 * [KR] 디코딩된 이미지를 임시 2D 캔버스에 그려 RGBA 픽셀을 읽은 뒤 즉시 캔버스 크기를 0으로 해제합니다.
 */
function readCanvasRgba(source: CanvasImageSource, width: number, height: number): Uint8ClampedArray {
  const canvas =
    typeof document !== 'undefined'
      ? document.createElement('canvas')
      : typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(width, height)
        : null;
  if (!canvas) throw new Error('이미지 분석용 브라우저 캔버스를 사용할 수 없어요.');

  try {
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) throw new Error('이미지 분석 컨텍스트를 초기화하지 못했어요.');
    ctx.drawImage(source, 0, 0, width, height);
    return ctx.getImageData(0, 0, width, height).data;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * [EN] Validates MIME whitelist and 10MB cap, decodes RGBA pixels on-device, and releases resources.
 * [KR] MIME 화이트리스트와 10MB 크기 제한을 검증한 뒤 브라우저 온디바이스로 분석하고 자원을 해제합니다.
 */
export async function analyzeSmartThingsGraphFile(file: File, options?: GraphCaptureOptions): Promise<GraphCaptureResult> {
  if (!ALLOWED_MIME_TYPES.has((file.type || '').toLowerCase())) {
    throw new Error('PNG, JPEG, WEBP 이미지 파일만 분석할 수 있어요.');
  }
  if (file.size <= 0 || file.size > MAX_GRAPH_FILE_BYTES) {
    throw new Error('스크린샷 파일 크기는 10MB 이하만 지원해요.');
  }
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    try {
      return analyzeSmartThingsGraphImageData(readCanvasRgba(bitmap, bitmap.width, bitmap.height), bitmap.width, bitmap.height, options);
    } finally {
      bitmap.close?.();
    }
  }
  if (typeof Image !== 'undefined' && typeof URL?.createObjectURL === 'function') {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('스크린샷 이미지를 불러오지 못했어요.'));
        el.src = objectUrl;
      });
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      return analyzeSmartThingsGraphImageData(readCanvasRgba(img, w, h), w, h, options);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }
  throw new Error('현재 환경에서는 브라우저 이미지 디코더를 사용할 수 없어요.');
}
