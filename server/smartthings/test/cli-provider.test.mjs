/**
 * [EN] Unit tests for SmartThings CLI multi-profile validation and argument builder.
 * [KR] SmartThings CLI 멀티 프로필 검증 및 인자 생성기 단위 테스트입니다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSmartThingsCliArgs,
  createCliSmartThingsClient,
  normalizeCliProfile,
  probeSmartThingsCli,
} from '../cli-provider.mjs';
import { ApiError } from '../security.mjs';

test('normalizeCliProfile returns empty string for blank or omitted values', () => {
  assert.equal(normalizeCliProfile(), '');
  assert.equal(normalizeCliProfile(undefined), '');
  assert.equal(normalizeCliProfile(null), '');
  assert.equal(normalizeCliProfile(''), '');
  assert.equal(normalizeCliProfile('   '), '');
});

test('normalizeCliProfile accepts trimmed alphanumeric profile names up to 40 chars', () => {
  assert.equal(normalizeCliProfile('teamlead'), 'teamlead');
  assert.equal(normalizeCliProfile('home-2'), 'home-2');
  assert.equal(normalizeCliProfile('  Home_01  '), 'Home_01');
  assert.equal(normalizeCliProfile('a'), 'a');
  const maxLen = 'a'.repeat(40);
  assert.equal(normalizeCliProfile(maxLen), maxLen);
});

test('normalizeCliProfile rejects leading dash, whitespace, path/shell chars, and >40 chars', () => {
  const invalidProfiles = [
    '--evil',
    '-p',
    '_leading',
    'team lead',
    'team/lead',
    '../secret',
    'lead;id',
    'lead&&whoami',
    '$(id)',
    'a'.repeat(41),
    123,
  ];
  for (const bad of invalidProfiles) {
    assert.throws(
      () => normalizeCliProfile(bad),
      (err) => err instanceof ApiError && err.status === 400 && err.code === 'invalid_profile',
    );
  }
});

test('buildSmartThingsCliArgs keeps base args unchanged when profile is empty', () => {
  const base = ['devices', '--json'];
  const built = buildSmartThingsCliArgs(base);
  assert.deepEqual(built, ['devices', '--json']);
  assert.notEqual(built, base);
  assert.deepEqual(buildSmartThingsCliArgs(base, '   '), ['devices', '--json']);
});

test('buildSmartThingsCliArgs prepends --profile when a valid profile is provided', () => {
  assert.deepEqual(
    buildSmartThingsCliArgs(['devices:status', 'dev-1', '--json'], 'teamlead'),
    ['--profile', 'teamlead', 'devices:status', 'dev-1', '--json'],
  );
  assert.deepEqual(
    buildSmartThingsCliArgs(['devices', '--json'], '  home-2  '),
    ['--profile', 'home-2', 'devices', '--json'],
  );
});

test('buildSmartThingsCliArgs rejects invalid profiles before execution', () => {
  assert.throws(
    () => buildSmartThingsCliArgs(['devices', '--json'], '--evil'),
    (err) => err instanceof ApiError && err.status === 400 && err.code === 'invalid_profile',
  );
});

test('createCliSmartThingsClient and probeSmartThingsCli validate profile option', async () => {
  const defaultClient = createCliSmartThingsClient();
  const teamClient = createCliSmartThingsClient({ profile: 'teamlead' });
  for (const client of [defaultClient, teamClient]) {
    assert.equal(typeof client.devices, 'function');
    assert.equal(typeof client.device, 'function');
    assert.equal(typeof client.status, 'function');
    assert.equal(typeof client.history, 'function');
  }
  assert.throws(
    () => createCliSmartThingsClient({ profile: '--evil' }),
    (err) => err instanceof ApiError && err.status === 400 && err.code === 'invalid_profile',
  );
  await assert.rejects(
    () => probeSmartThingsCli({ profile: 'bad/name' }),
    (err) => err instanceof ApiError && err.status === 400 && err.code === 'invalid_profile',
  );
});
