/**
 * [EN] Unit tests for login provider flags and guardian-facing Firebase auth error guidance.
 * [KR] 로그인 제공업체 플래그와 보호자용 Firebase 인증 오류 안내 문구를 검증하는 단위 테스트입니다.
 */
import { describe, expect, it } from 'vitest';
import { TEAM_GOOGLE_SIGN_IN_ENABLED, TEAM_SAMSUNG_SIGN_IN_ENABLED } from '@/config/team';
import { accountError } from '@/lib/firebase/bridge';

describe('Firebase login configuration and guidance', () => {
  it('enables Google sign-in button while keeping unissued Samsung OIDC disabled', () => {
    expect(TEAM_GOOGLE_SIGN_IN_ENABLED).toBe(true);
    expect(TEAM_SAMSUNG_SIGN_IN_ENABLED).toBe(false);
  });

  it('guides users cleanly when Google provider is disabled in Firebase Console', () => {
    const message = accountError({ code: 'auth/operation-not-allowed' });
    expect(message).toContain('Firebase 콘솔');
    expect(message).toContain('이메일 회원가입');
  });

  it('prompts first-time users to sign up when email credentials are not found', () => {
    const message = accountError({ code: 'auth/invalid-credential' });
    expect(message).toContain('이메일과 비밀번호를 다시 확인');
    expect(message).toContain('회원가입');
  });
});
