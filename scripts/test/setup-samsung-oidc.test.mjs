/**
 * [EN] Unit tests for the Samsung OIDC Identity Platform CLI setup script.
 *      Verifies env validation, HTTPS issuer enforcement, secret non-leakage, and create/update API flows.
 * [KR] 삼성 OIDC Identity Platform CLI 설정 스크립트의 단위 테스트입니다.
 *      환경변수 검증, HTTPS issuer 강제, 시크릿 비노출, 생성/갱신 API 흐름을 검증합니다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOidcPayload,
  checkDiscovery,
  parseArgs,
  SAMSUNG_PROVIDER_ID,
  upsertSamsungOidcConfig,
  validateOidcEnv,
} from '../setup-samsung-oidc.mjs';

test('parseArgs defaults to check mode and warming-up-bapmunna project', () => {
  assert.deepEqual(parseArgs([]), { mode: 'check', projectId: 'warming-up-bapmunna' });
  assert.deepEqual(parseArgs(['--apply', '--project=custom-proj']), { mode: 'apply', projectId: 'custom-proj' });
});

test('validateOidcEnv enforces required fields and HTTPS issuer without leaking secrets', () => {
  const secret = 'super-secret-samsung-value-9999';
  const bad = validateOidcEnv({
    SAMSUNG_OIDC_CLIENT_ID: 'client-123456',
    SAMSUNG_OIDC_CLIENT_SECRET: secret,
    SAMSUNG_OIDC_ISSUER: 'http://insecure.example.com/',
  });
  assert.equal(bad.ok, false);
  assert.equal(JSON.stringify(bad.errors).includes(secret), false);
  assert.ok(bad.errors.some((msg) => msg.includes('https://')));

  const good = validateOidcEnv({
    SAMSUNG_OIDC_CLIENT_ID: 'client-123456',
    SAMSUNG_OIDC_CLIENT_SECRET: secret,
    SAMSUNG_OIDC_ISSUER: 'https://oidc.example.com/auth/',
  });
  assert.equal(good.ok, true);
  assert.equal(good.issuer, 'https://oidc.example.com/auth');
});

test('buildOidcPayload uses authorization code flow for oidc.samsung', () => {
  const body = buildOidcPayload({
    clientId: 'cid-123456',
    clientSecret: 'sec-12345678',
    issuer: 'https://oidc.example.com',
  });
  assert.deepEqual(body, {
    displayName: '삼성 계정',
    enabled: true,
    clientId: 'cid-123456',
    clientSecret: 'sec-12345678',
    issuer: 'https://oidc.example.com',
    responseType: { code: true },
  });
});

test('checkDiscovery verifies required OIDC metadata endpoints', async () => {
  const fakeFetch = async (url) => {
    assert.equal(url, 'https://oidc.example.com/.well-known/openid-configuration');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        issuer: 'https://oidc.example.com',
        authorization_endpoint: 'https://oidc.example.com/authorize',
        token_endpoint: 'https://oidc.example.com/token',
        jwks_uri: 'https://oidc.example.com/jwks',
        scopes_supported: ['openid', 'email'],
      }),
    };
  };
  const result = await checkDiscovery('https://oidc.example.com', fakeFetch);
  assert.equal(result.ok, true);
  assert.equal(result.supportsEmail, true);
});

test('upsertSamsungOidcConfig creates oidc.samsung on 404 and updates on 200 without exposing secrets', async () => {
  const secret = 'never-leak-this-secret-value';
  const calls = [];
  const createFetcher = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body });
    if (init.method === 'GET') return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ name: 'projects/warming-up-bapmunna/oauthIdpConfigs/oidc.samsung', enabled: true }) };
  };

  const created = await upsertSamsungOidcConfig({
    projectId: 'warming-up-bapmunna',
    accessToken: 'fake-access-token',
    config: { clientId: 'cid-123456', clientSecret: secret, issuer: 'https://oidc.example.com' },
    fetcher: createFetcher,
  });
  assert.equal(created.ok, true);
  assert.equal(created.action, 'created');
  assert.equal(created.providerId, SAMSUNG_PROVIDER_ID);
  assert.equal(JSON.stringify(created).includes(secret), false);
  assert.equal(calls[1].method, 'POST');
  assert.ok(calls[1].url.includes('oauthIdpConfigId=oidc.samsung'));

  const updateCalls = [];
  const updateFetcher = async (url, init) => {
    updateCalls.push({ url, method: init.method });
    if (init.method === 'GET') return { ok: true, status: 200, json: async () => ({ enabled: false }) };
    return { ok: true, status: 200, json: async () => ({ name: 'projects/warming-up-bapmunna/oauthIdpConfigs/oidc.samsung', enabled: true }) };
  };
  const updated = await upsertSamsungOidcConfig({
    projectId: 'warming-up-bapmunna',
    accessToken: 'fake-access-token',
    config: { clientId: 'cid-123456', clientSecret: secret, issuer: 'https://oidc.example.com' },
    fetcher: updateFetcher,
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.action, 'updated');
  assert.equal(updateCalls[1].method, 'PATCH');
  assert.ok(updateCalls[1].url.includes('updateMask='));
});

test('upsertSamsungOidcConfig maps HTTP 403 to Identity Platform upgrade guidance', async () => {
  const denied = await upsertSamsungOidcConfig({
    projectId: 'warming-up-bapmunna',
    accessToken: 'fake-access-token',
    config: { clientId: 'cid-123456', clientSecret: 'sec-12345678', issuer: 'https://oidc.example.com' },
    fetcher: async () => ({ ok: false, status: 403, json: async () => ({}) }),
  });
  assert.equal(denied.ok, false);
  assert.ok(denied.message.includes('Identity Platform'));
});
