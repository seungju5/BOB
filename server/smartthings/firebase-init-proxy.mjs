/**
 * [EN] Loopback development helper that fetches public Firebase Hosting init config
 *      from the team site and returns only the four validated client fields.
 * [KR] 로컬 개발 환경 전용 헬퍼로, 팀 Firebase 호스팅의 공개 init.json을 조회해
 *      검증된 4개 클라이언트 설정 필드만 반환합니다.
 */
import { teamFirebaseConfig } from '../../firebase/provider/team-config.mjs';

const TEAM_PROJECT_ID = 'warming-up-bapmunna';
const TEAM_INIT_URL = `https://${TEAM_PROJECT_ID}.web.app/__/firebase/init.json`;
const CACHE_TTL_MS = 5 * 60 * 1000;

let cachedConfig = null;
let cachedUntil = 0;

/**
 * [EN] Returns the public Firebase web config for warming-up-bapmunna with short caching.
 * [KR] warming-up-bapmunna 공개 Firebase 웹 설정을 짧은 캐시와 함께 반환합니다.
 */
export async function fetchTeamFirebaseInit({ fetcher = fetch, now = () => Date.now() } = {}) {
  const current = now();
  if (cachedConfig && current < cachedUntil && fetcher === fetch) return cachedConfig;
  const response = await fetcher(TEAM_INIT_URL, {
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`firebase_init_${response.status}`);
  const validated = teamFirebaseConfig(await response.json(), TEAM_PROJECT_ID);
  if (fetcher === fetch) {
    cachedConfig = validated;
    cachedUntil = current + CACHE_TTL_MS;
  }
  return validated;
}
