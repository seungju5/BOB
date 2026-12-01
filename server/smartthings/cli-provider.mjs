/**
 * [EN] Official SmartThings CLI read-only client adapter for the loopback-only local verification bridge.
 *      Uses parameterized execFile('smartthings', ...) with zero shell interpolation and never reads credential files.
 * [KR] 로컬(127.0.0.1) 검증 브릿지 전용 공식 SmartThings CLI 읽기 어댑터입니다.
 *      셸 보간 없는 execFile 호출만 사용하며 인증 파일에 직접 접근하지 않습니다.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ApiError, identifier } from './security.mjs';

const execFileAsync = promisify(execFile);
const CLI_TIMEOUT_MS = 10_000;
const CLI_MAX_BUFFER = 4 * 1024 * 1024;
const CLI_PROFILE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

/**
 * [EN] Validates and normalizes an optional SmartThings CLI profile name.
 * [KR] 선택적 SmartThings CLI 프로필 이름을 검증하고 정규화합니다.
 */
export function normalizeCliProfile(profile = '') {
  if (profile === undefined || profile === null) return '';
  if (typeof profile !== 'string') throw new ApiError(400, 'invalid_profile');
  const normalized = profile.trim();
  if (!normalized) return '';
  if (!CLI_PROFILE_RE.test(normalized)) throw new ApiError(400, 'invalid_profile');
  return normalized;
}

/**
 * [EN] Builds parameterized SmartThings CLI arguments, prepending `--profile` when specified.
 * [KR] 지정된 프로필이 있으면 `--profile` 옵션을 앞에 붙여 안전한 CLI 인자 배열을 생성합니다.
 */
export function buildSmartThingsCliArgs(args, profile = '') {
  const normalized = normalizeCliProfile(profile);
  return normalized ? ['--profile', normalized, ...args] : [...args];
}

async function runSmartThingsCli(args, profile = '') {
  const cliArgs = buildSmartThingsCliArgs(args, profile);
  try {
    const { stdout } = await execFileAsync('smartthings', cliArgs, {
      timeout: CLI_TIMEOUT_MS,
      maxBuffer: CLI_MAX_BUFFER,
      env: { ...process.env, NO_COLOR: '1' },
    });
    return JSON.parse(stdout);
  } catch (error) {
    const msg = `${error?.stderr || ''} ${error?.message || ''}`.toLowerCase();
    if (/unauthorized|401|not logged|login|token/.test(msg)) {
      throw new ApiError(401, 'reconnect_required');
    }
    throw new ApiError(502, 'upstream_unavailable');
  }
}

/**
 * [EN] Checks whether the official smartthings CLI is installed and authenticated for the given profile.
 * [KR] 지정한 프로필로 공식 smartthings CLI가 설치·로그인되어 기기 목록 조회가 가능한지 확인합니다.
 */
export async function probeSmartThingsCli(options = {}) {
  const profile = normalizeCliProfile(options?.profile);
  try {
    const list = await runSmartThingsCli(['devices', '--json'], profile);
    return Array.isArray(list);
  } catch {
    return false;
  }
}

/**
 * [EN] Creates a read-only SmartThings client backed by the authenticated official CLI profile.
 * [KR] 지정한 프로필로 로그인된 공식 smartthings CLI를 통해 기기 목록·정보·전력 상태를 읽는 클라이언트를 생성합니다.
 */
export function createCliSmartThingsClient(options = {}) {
  const profile = normalizeCliProfile(options?.profile);
  return {
    async devices() {
      const list = await runSmartThingsCli(['devices', '--json'], profile);
      return Array.isArray(list) ? list : [];
    },
    async device(_token, deviceId) {
      if (!identifier(deviceId)) throw new ApiError(400, 'invalid_device');
      return runSmartThingsCli(['devices', deviceId, '--json'], profile);
    },
    async status(_token, deviceId) {
      if (!identifier(deviceId)) throw new ApiError(400, 'invalid_device');
      return runSmartThingsCli(['devices:status', deviceId, '--json'], profile);
    },
    async history(deviceId, limit = 80) {
      if (!identifier(deviceId)) throw new ApiError(400, 'invalid_device');
      const capped = Math.max(1, Math.min(200, Number(limit) || 80));
      const raw = await runSmartThingsCli(['devices:history', deviceId, '-L', String(capped), '-j'], profile);
      return Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
    },
  };
}
