/**
 * [EN] CLI tool to verify a personal 24-hour SmartThings PAT and inspect powerMeter plugs.
 *      Optionally exports a bapmunna.personal-meter.v2 JSON snapshot without storing raw watts.
 * [KR] 개인 24시간 일회성 SmartThings 토큰(PAT)으로 전력 측정 플러그 수신을 즉시 검증하고,
 *      선택적으로 원시 전력값(W)이 제거된 개인 점검 파일(v2)로 저장하는 CLI 도구입니다.
 */
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { meterSignal } from '../server/smartthings/cooking-signal.mjs';
import {
  classifyDeviceKind,
  deviceTypeOf,
  loadEnvPat,
  resolveMeterComponents,
  selectMeterComponent,
} from '../server/smartthings/pat-bridge.mjs';
import { identifier } from '../server/smartthings/security.mjs';
import { meterObservation, safeDevice, smartThingsClient } from '../server/smartthings/smartthings.mjs';

const USAGE = [
  '사용법:',
  '  1) .env.local 파일에 SMARTTHINGS_PAT=발급받은토큰 저장 후:',
  '     npm run check:pat',
  '  2) 특정 플러그/멀티탭 채널 지정 및 개인 점검 파일(.json) 저장:',
  '     npm run check:pat -- --device "플러그 이름 또는 ID" --component outlet1 --out "./personal-check.json"',
].join('\n');

const kst = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  dateStyle: 'medium',
  timeStyle: 'medium',
});

/**
 * [EN] Prints non-PII Korean troubleshooting hints for C2C plugs or missing power timestamps.
 * [KR] C2C(클라우드 연동) 플러그나 실시간 전력 타임스탬프 미수신 시 한글 점검 힌트를 출력합니다.
 */
function printTroubleshootingHints({ kind, deviceType, reading }) {
  if (kind === 'unknown') {
    console.log(
      `  - 안내(클라우드 연동 기기): type=${deviceType} 플러그는 제조사 클라우드(C2C) 연동 기기라 분류가 unknown으로 표시되지만 powerMeter 취사 판정은 정상 확인할 수 있습니다.`,
    );
  }
  if (!reading) {
    console.log(
      '  - 안내(전력 시각 없음): 플러그가 아직 타임스탬프가 포함된 실시간 W 값을 보고하지 않았습니다. 연결된 가전(밥솥 등)을 1~2분간 잠시 켠 뒤 다시 조회해 보세요.',
    );
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      device: { type: 'string' },
      component: { type: 'string' },
      out: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }

  const componentSelector = values.component?.trim() || '';
  if (componentSelector && !identifier(componentSelector)) {
    console.error(`--component 값("${componentSelector}") 형식이 올바르지 않습니다. 영문·숫자·밑줄·하이픈만 사용해 주세요.`);
    process.exitCode = 1;
    return;
  }

  const token = loadEnvPat();
  if (!token) {
    console.error('SMARTTHINGS_PAT가 설정되지 않았습니다.');
    console.error('프로젝트 루트의 .env.local 파일에 SMARTTHINGS_PAT=<24시간토큰> 을 입력해 주세요.');
    process.exitCode = 1;
    return;
  }

  const client = smartThingsClient({ clientId: '', secret: '', redirect: '', appId: '' });
  console.log('1) SmartThings 전력 측정(powerMeter) 기기 목록 조회 중…');
  const devices = await client.devices(token);
  if (!devices.length) {
    console.log('전력 측정(powerMeter) 기능을 지원하는 기기가 계정에서 조회되지 않았습니다.');
    console.log('SmartThings 앱에 스마트 플러그가 등록돼 있는지, PAT 권한에 r:devices:* 가 포함됐는지 확인해 주세요.');
    return;
  }

  console.log(`\n감지된 전력 측정 기기 ${devices.length}대:`);
  for (const item of devices) {
    const info = safeDevice(item);
    const kind = classifyDeviceKind(item);
    const deviceType = deviceTypeOf(item);
    const meterComponents = resolveMeterComponents(item).map((part) => part.id);
    console.log(
      ` - [${kind} / type=${deviceType}] ${info.label} (id: ${info.id}, meterComponents: [${meterComponents.join(', ')}])`,
    );
  }

  const selector = values.device?.trim().normalize('NFC');
  const targets = selector
    ? devices.filter(
        (d) => d.deviceId === selector || String(d.label || d.name || '').normalize('NFC') === selector,
      )
    : devices;

  if (!targets.length) {
    console.error(`\n지정한 기기("${selector}")를 찾지 못했습니다.`);
    process.exitCode = 1;
    return;
  }

  console.log('\n2) 각 기기 전력 상태(status) 조회 결과 (원시 W 비저장 · 700W 취사 기준 판정):');
  let exported = null;
  for (const item of targets) {
    const info = safeDevice(item);
    const kind = classifyDeviceKind(item);
    const deviceType = deviceTypeOf(item);
    const meters = resolveMeterComponents(item);
    const meterComponents = meters.map((part) => part.id);

    let selectedComponentId = '';
    try {
      selectedComponentId = selectMeterComponent(meters, componentSelector);
    } catch (error) {
      if (error?.code === 'invalid_component') {
        console.log(
          ` - ${info.label}: 지정한 채널("${componentSelector}")을 찾지 못했습니다. 사용 가능 meterComponents: [${meterComponents.join(', ')}]`,
        );
      } else {
        const hint = meterComponents[0] ? ` (예: --component ${meterComponents[0]})` : '';
        console.log(
          ` - ${info.label}: 복수 전력계 채널([${meterComponents.join(', ')}])이 있어 단일 구분할 수 없습니다. --component 옵션으로 채널을 지정해 주세요.${hint}`,
        );
      }
      continue;
    }

    const status = await client.status(token, item.deviceId);
    const checkedAt = Date.now();
    const signal = meterSignal(meterObservation(status, checkedAt, selectedComponentId));
    const cookingLabel = signal.reading
      ? signal.reading.cooking
        ? '취사 기준(700W 이상) 해당'
        : '취사 기준 미만(대기/보온 등)'
      : '전력 측정 시각 없음';

    console.log(`\n▶ ${info.label} [${kind} / type=${deviceType} / component=${selectedComponentId}]`);
    console.log(`  - 기기 진단: type=${deviceType}, meterComponents=[${meterComponents.join(', ')}]`);
    console.log(`  - API 응답 수신: 성공 (${kst.format(checkedAt)})`);
    console.log(`  - 전력 판정: ${cookingLabel}`);
    if (signal.reading) console.log(`  - 전력 측정 시각: ${kst.format(signal.reading.measuredAt)}`);
    if (signal.energy) console.log(`  - 누적 전력량 기록 시각: ${kst.format(signal.energy.measuredAt)}`);
    printTroubleshootingHints({ kind, deviceType, reading: signal.reading });

    if (!exported && (signal.reading || signal.energy)) {
      exported = {
        format: 'bapmunna.personal-meter.v2',
        deviceKind: kind,
        deviceType,
        componentId: selectedComponentId,
        checkedAt,
        reading: signal.reading,
        energy: signal.energy,
      };
    }
  }

  if (values.out) {
    if (!exported) {
      console.error('\n저장할 유효한 전력/누적량 기록이 없어 파일을 생성하지 않았습니다.');
      process.exitCode = 1;
      return;
    }
    const outPath = resolve(values.out);
    await writeFile(outPath, `${JSON.stringify(exported, null, 2)}\n`, { mode: 0o600 });
    console.log(`\n개인 점검 파일 저장 완료: ${outPath}`);
  }
}

main().catch((error) => {
  const code = error?.code || 'unknown_error';
  if (code === 'reconnect_required') {
    console.error('SmartThings 인증 실패(401): 일회성 토큰(PAT)이 만료되었거나 잘못되었습니다. 새 토큰을 발급해 주세요.');
  } else if (code === 'permission_required') {
    console.error('SmartThings 권한 부족(403): PAT 발급 시 Devices 읽기 권한(r:devices:*)을 체크해 주세요.');
  } else {
    console.error(`SmartThings 조회 실패(${code}): 네트워크 상태와 토큰을 확인해 주세요.`);
  }
  process.exitCode = 1;
});
