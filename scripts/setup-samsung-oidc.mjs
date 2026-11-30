/**
 * [EN] CLI utility to validate prerequisites and register/update the `oidc.samsung`
 *      provider in Firebase Authentication (Identity Platform Admin API v2).
 *      Reads credentials only from process.env or local gitignored .env.local; never logs secrets.
 * [KR] Firebase Authentication(Identity Platform Admin API v2)에 `oidc.samsung` 제공업체를
 *      사전 점검(`--check`)하거나 등록·갱신(`--apply`)하는 CLI 스크립트입니다.
 *      자격증명은 환경변수 또는 git 제외된 .env.local에서만 읽으며 시크릿을 절대 출력하지 않습니다.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_PROJECT_ID = 'warming-up-bapmunna';
export const SAMSUNG_PROVIDER_ID = 'oidc.samsung';
const IDENTITY_ADMIN_BASE = 'https://identitytoolkit.googleapis.com/admin/v2';

/**
 * [EN] Parses CLI flags (`--check`, `--apply`, `--project=<id>`).
 * [KR] CLI 인자(`--check`, `--apply`, `--project=<id>`)를 파싱합니다.
 */
export function parseArgs(argv = process.argv.slice(2)) {
  const apply = argv.includes('--apply');
  const projectArg = argv.find((arg) => arg.startsWith('--project='));
  const projectId = (projectArg ? projectArg.slice('--project='.length) : process.env.FIREBASE_PROJECT_ID || DEFAULT_PROJECT_ID).trim();
  return { mode: apply ? 'apply' : 'check', projectId };
}

/**
 * [EN] Loads KEY=VALUE pairs from a local .env.local file without overriding existing process.env keys.
 * [KR] 기존 process.env 값을 덮어쓰지 않고 로컬 .env.local의 KEY=VALUE 항목을 읽습니다.
 */
export function loadLocalEnv(envPath = resolve(import.meta.dirname, '../.env.local'), baseEnv = process.env) {
  const merged = { ...baseEnv };
  try {
    for (const rawLine of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const match = /^([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
      if (!match) continue;
      const [, key, rawVal] = match;
      if (!merged[key]) merged[key] = rawVal.trim().replace(/^(['"])(.*)\1$/, '$2');
    }
  } catch { /* .env.local is optional */ }
  return merged;
}

/**
 * [EN] Validates Samsung OIDC environment settings without returning or formatting secret values in errors.
 * [KR] 시크릿 원문을 에러 메시지에 노출하지 않으면서 삼성 OIDC 환경변수를 검증합니다.
 */
export function validateOidcEnv(env) {
  const clientId = String(env.SAMSUNG_OIDC_CLIENT_ID || '').trim();
  const clientSecret = String(env.SAMSUNG_OIDC_CLIENT_SECRET || '').trim();
  const issuerRaw = String(env.SAMSUNG_OIDC_ISSUER || '').trim().replace(/\/+$/, '');
  const errors = [];

  if (!clientId || clientId.length < 6) errors.push('SAMSUNG_OIDC_CLIENT_ID가 비어 있거나 너무 짧습니다.');
  if (!clientSecret || clientSecret.length < 8) errors.push('SAMSUNG_OIDC_CLIENT_SECRET이 비어 있거나 너무 짧습니다.');

  let issuer = '';
  if (!issuerRaw) {
    errors.push('SAMSUNG_OIDC_ISSUER가 비어 있습니다. (예: https://... 삼성 OIDC 발급자 URL)');
  } else {
    try {
      const parsed = new URL(issuerRaw);
      if (parsed.protocol !== 'https:') errors.push('SAMSUNG_OIDC_ISSUER는 반드시 https:// 주소여야 합니다.');
      else issuer = parsed.origin + parsed.pathname.replace(/\/+$/, '');
    } catch {
      errors.push('SAMSUNG_OIDC_ISSUER 형식이 올바른 URL이 아닙니다.');
    }
  }
  return { ok: errors.length === 0, errors, clientId, clientSecret, issuer };
}

/**
 * [EN] Builds the Identity Platform OAuthIdpConfig request body for authorization-code OIDC flow.
 * [KR] Authorization Code 흐름을 사용하는 Identity Platform OAuthIdpConfig 본문을 생성합니다.
 */
export function buildOidcPayload({ clientId, clientSecret, issuer, displayName = '삼성 계정' }) {
  return {
    displayName,
    enabled: true,
    clientId,
    clientSecret,
    issuer,
    responseType: { code: true },
  };
}

/**
 * [EN] Verifies the issuer's OpenID Connect discovery document exposes required endpoints.
 * [KR] 발급자의 OpenID Connect discovery 문서에 필수 엔드포인트가 있는지 점검합니다.
 */
export async function checkDiscovery(issuer, fetcher = fetch) {
  const discoveryUrl = `${issuer}/.well-known/openid-configuration`;
  const res = await fetcher(discoveryUrl, { headers: { Accept: 'application/json' } });
  if (!res.ok) return { ok: false, reason: `OIDC discovery 응답 오류 (HTTP ${res.status})` };
  const doc = await res.json();
  const missing = ['issuer', 'authorization_endpoint', 'token_endpoint', 'jwks_uri'].filter((k) => !doc?.[k]);
  const supportsEmail = Array.isArray(doc?.scopes_supported) ? doc.scopes_supported.includes('email') : null;
  return { ok: missing.length === 0, missing, supportsEmail, discoveryUrl };
}

/**
 * [EN] Obtains a short-lived Google Cloud access token from the local gcloud CLI session.
 * [KR] 로컬 gcloud CLI 세션에서 단기 액세스 토큰을 가져옵니다(출력 금지).
 */
export function getGcloudAccessToken(runner = execFileSync) {
  try {
    const token = String(runner('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).trim();
    return token ? { ok: true, token } : { ok: false, reason: 'gcloud 로그인 계정이 없습니다.' };
  } catch {
    return { ok: false, reason: 'gcloud 미설치 또는 미로그인 상태입니다. 먼저 `gcloud auth login`을 실행해 주세요.' };
  }
}

/**
 * [EN] Creates or updates `oidc.samsung` via Identity Platform Admin API v2 without leaking secrets.
 * [KR] 시크릿을 노출하지 않고 Identity Platform Admin API v2로 `oidc.samsung`을 생성 또는 갱신합니다.
 */
export async function upsertSamsungOidcConfig({ projectId, accessToken, config, fetcher = fetch }) {
  const base = `${IDENTITY_ADMIN_BASE}/projects/${encodeURIComponent(projectId)}/oauthIdpConfigs`;
  const target = `${base}/${SAMSUNG_PROVIDER_ID}`;
  const authHeaders = {
    Authorization: `Bearer ${accessToken}`,
    'x-goog-user-project': projectId,
    'Content-Type': 'application/json',
  };

  const existing = await fetcher(target, { method: 'GET', headers: authHeaders });
  if (existing.status !== 200 && existing.status !== 404) {
    return { ok: false, action: 'lookup', status: existing.status, message: classifyApiError(existing.status) };
  }

  const payload = JSON.stringify(buildOidcPayload(config));
  const isUpdate = existing.status === 200;
  const url = isUpdate
    ? `${target}?updateMask=displayName,enabled,clientId,clientSecret,issuer,responseType`
    : `${base}?oauthIdpConfigId=${encodeURIComponent(SAMSUNG_PROVIDER_ID)}`;
  const writeRes = await fetcher(url, { method: isUpdate ? 'PATCH' : 'POST', headers: authHeaders, body: payload });

  if (!writeRes.ok) {
    return { ok: false, action: isUpdate ? 'update' : 'create', status: writeRes.status, message: classifyApiError(writeRes.status) };
  }
  const saved = await writeRes.json();
  return {
    ok: true,
    action: isUpdate ? 'updated' : 'created',
    providerId: SAMSUNG_PROVIDER_ID,
    name: saved?.name || `projects/${projectId}/oauthIdpConfigs/${SAMSUNG_PROVIDER_ID}`,
    enabled: Boolean(saved?.enabled),
  };
}

function classifyApiError(status) {
  if (status === 401) return 'gcloud 인증이 만료되었습니다. `gcloud auth login` 후 다시 시도해 주세요.';
  if (status === 403) return '권한이 없거나 프로젝트에 Identity Platform(Blaze 업그레이드)이 활성화되지 않았습니다.';
  if (status === 400) return '요청 설정값(Issuer/Client ID 또는 Identity Platform 상태)을 다시 확인해 주세요.';
  return `Identity Platform API 오류가 발생했습니다 (HTTP ${status}).`;
}

async function main() {
  const { mode, projectId } = parseArgs();
  const callbackUrl = `https://${projectId}.firebaseapp.com/__/auth/handler`;
  const env = loadLocalEnv();
  const validation = validateOidcEnv(env);
  const gcloud = getGcloudAccessToken();

  console.log(`[밥뭇나 삼성 OIDC 설정] 프로젝트: ${projectId} | 모드: ${mode}`);
  console.log(`- 삼성 개발자 콘솔 등록 콜백 URL: ${callbackUrl}`);
  console.log(`- gcloud 인증: ${gcloud.ok ? '정상 (로그인됨)' : `미완료 — ${gcloud.reason}`}`);
  console.log(`- OIDC 환경변수: ${validation.ok ? `정상 (issuer=${validation.issuer})` : '미완료'}`);
  for (const err of validation.errors) console.log(`  · ${err}`);

  if (validation.ok) {
    const disc = await checkDiscovery(validation.issuer).catch(() => ({ ok: false, reason: 'discovery 문서 네트워크 조회 실패' }));
    console.log(`- OIDC Discovery 점검: ${disc.ok ? `정상 (email scope=${disc.supportsEmail ?? '미명시'})` : `확인 필요 — ${disc.reason || disc.missing?.join(', ')}`}`);
  }

  if (mode === 'check') {
    console.log('\n다음 단계: 위 항목이 모두 정상이면 `npm run auth:samsung-oidc -- --apply` 로 Firebase에 등록하세요.');
    process.exitCode = validation.ok && gcloud.ok ? 0 : 1;
    return;
  }

  if (!gcloud.ok || !validation.ok) {
    console.error('\n[중단] gcloud 인증과 SAMSUNG_OIDC_* 환경변수가 모두 준비된 뒤 --apply를 실행해 주세요.');
    process.exitCode = 1;
    return;
  }

  const result = await upsertSamsungOidcConfig({
    projectId,
    accessToken: gcloud.token,
    config: { clientId: validation.clientId, clientSecret: validation.clientSecret, issuer: validation.issuer },
  });

  if (!result.ok) {
    console.error(`\n[실패] ${result.message}`);
    process.exitCode = 1;
    return;
  }

  console.log(`\n[완료] ${result.providerId} 제공업체가 ${result.action === 'created' ? '신규 등록' : '갱신'}되었습니다.`);
  console.log('이제 config/team.ts 의 TEAM_SAMSUNG_SIGN_IN_ENABLED = true 로 변경한 뒤 검증·배포해 주세요.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => {
    console.error('[오류] 삼성 OIDC 설정 실행 중 예기치 않은 문제가 발생했습니다.');
    process.exitCode = 1;
  });
}
