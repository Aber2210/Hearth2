// F12-03 / NFR-S3 认证状态持久化：会话哈希、已用 TOTP 时间步与失败/锁定计数跨重启保留，损坏状态 fail-closed。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AccountConfig } from '../src/auth.ts';
import { totp } from '../src/totp.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { type Hub } from '../src/server.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const NOW_MS = Date.parse('2026-12-17T00:00:00.000Z');
const SECRET = 'JBSWY3DPEHPK3PXP';
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', name: '房主', role: 'owner', token: 'owner-token', totpSecret: SECRET },
  { id: 'caregiver', name: '照护者', role: 'caregiver', token: 'care-token' },
];
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f12-authstate-'));
const login = (hub: Hub, token: string, code: string): Promise<Response> =>
  fetch(`${hub.url}/api/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, code }),
  });
const auth = (hub: Hub, token: string): Promise<Response> =>
  fetch(`${hub.url}/api/health`, { headers: { authorization: `Bearer ${token}` } });
const wrongCode = (ms: number): string => (totp(SECRET, ms) === '000000' ? '111111' : '000000');
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

test('F12-03 sessions, consumed TOTP steps and lockouts survive restart; malformed state fails closed', async () => {
  const dataDir = freshDir();
  const statePath = join(dataDir, 'auth-state.json');
  let nowMs = NOW_MS;
  const base = {
    scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, now: () => new Date(nowMs).toISOString(),
    auth: { sessionTtlMs: 120_000, maxFailures: 3, failureWindowMs: 120_000, lockoutMs: 60_000 },
  };

  let hub: Hub = await createHub(base);
  let session1 = '';
  try {
    const opened = await login(hub, 'owner-token', totp(SECRET, nowMs));
    assert.equal(opened.status, 200);
    session1 = (await opened.json() as { session: string }).session;
    assert.equal(existsSync(statePath), true, 'a successful login persists the auth state');
    const text = readFileSync(statePath, 'utf8');
    assert.equal(text.includes(session1), false, 'raw session tokens are never stored');
    assert.equal(text.includes(sha256(session1)), true, 'only the session token hash is stored');
    assert.equal(text.includes('owner-token'), false, 'account tokens are not in the auth state file');
    const doc = JSON.parse(text) as { version: number; sessions: unknown[]; usedSteps: Record<string, number[]> };
    assert.equal(doc.version, 1);
    assert.equal(doc.sessions.length, 1);
    assert.equal(doc.usedSteps.owner?.length, 1);
  } finally {
    await hub.close();
  }

  hub = await createHub(base);
  try {
    assert.equal((await auth(hub, session1)).status, 200, 'the session survives a restart');
    const replay = await login(hub, 'owner-token', totp(SECRET, nowMs));
    assert.equal(replay.status, 401);
    assert.match(((await replay.json()) as { message: string }).message, /已使用/, 'the consumed TOTP step survives a restart');
    const wrong = wrongCode(nowMs);
    for (let index = 0; index < 2; index++) {
      const bad = await login(hub, 'owner-token', wrong);
      assert.equal(bad.status, 401);
      assert.equal(((await bad.json()) as { error: string }).error, 'totp_invalid');
    }
    const locked = await login(hub, 'owner-token', totp(SECRET, nowMs));
    assert.equal(locked.status, 429);
    assert.equal(((await locked.json()) as { error: string }).error, 'locked');
    assert.equal((await auth(hub, session1)).status, 200, 'lockout does not revoke existing sessions');
    const persisted = JSON.parse(readFileSync(statePath, 'utf8')) as { failures: Record<string, { count: number; lockedUntilMs?: number }> };
    assert.equal(persisted.failures.owner?.count, 3, 'the replay counts as one failure plus two wrong codes');
    assert.equal(typeof persisted.failures.owner?.lockedUntilMs, 'number');
  } finally {
    await hub.close();
  }

  hub = await createHub(base);
  try {
    const stillLocked = await login(hub, 'owner-token', totp(SECRET, nowMs));
    assert.equal(stillLocked.status, 429, 'the lockout survives a restart');
    assert.equal(((await stillLocked.json()) as { error: string }).error, 'locked');
  } finally {
    await hub.close();
  }

  nowMs += 60_000;
  hub = await createHub(base);
  let session2 = '';
  try {
    const unlocked = await login(hub, 'owner-token', totp(SECRET, nowMs));
    assert.equal(unlocked.status, 200, 'the unconsumed code works after the persisted lockout expires');
    session2 = (await unlocked.json() as { session: string }).session;
    assert.notEqual(session2, session1);
    assert.equal((await auth(hub, session1)).status, 200, 'the first session is still valid before its TTL');
  } finally {
    await hub.close();
  }

  nowMs += 70_000;
  hub = await createHub(base);
  try {
    const expired = await auth(hub, session1);
    assert.equal(expired.status, 401, 'session expiry is enforced across restarts');
    assert.match(((await expired.json()) as { message: string }).message, /过期/);
    assert.equal((await auth(hub, session2)).status, 200, 'the newer persisted session is still valid');
  } finally {
    await hub.close();
  }

  writeFileSync(statePath, '{not json', 'utf8');
  await assert.rejects(() => createHub(base), /认证状态文件不是合法的 JSON/, 'malformed JSON fails closed');
  writeFileSync(statePath, JSON.stringify({ version: 1, sessions: [{ hash: 'not-hex', accountId: 'owner', expiresAtMs: 1 }], usedSteps: {}, failures: {} }), 'utf8');
  await assert.rejects(() => createHub(base), /sessions\[0\] 不合法/, 'malformed session entries fail closed');
  writeFileSync(statePath, JSON.stringify({ version: 2, sessions: [], usedSteps: {}, failures: {} }), 'utf8');
  await assert.rejects(() => createHub(base), /版本或结构不正确/, 'unsupported versions fail closed');

  const legacyDir = freshDir();
  const legacy = await createHub({ scene, plan, dataDir: legacyDir, port: 0, clock: false, token: 'solo-token' });
  try {
    assert.equal(existsSync(join(legacyDir, 'auth-state.json')), false, 'legacy single-token mode has no auth state file');
  } finally {
    await legacy.close();
  }
});

test('F12-03 invalidating sessions on token rotation persists across restart', async () => {
  const dataDir = freshDir();
  let nowMs = NOW_MS;
  const base = {
    scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, now: () => new Date(nowMs).toISOString(),
  };
  let hub: Hub = await createHub(base);
  let session = '';
  let rotated = '';
  try {
    const opened = await login(hub, 'owner-token', totp(SECRET, nowMs));
    assert.equal(opened.status, 200);
    session = (await opened.json() as { session: string }).session;
    const response = await fetch(`${hub.url}/api/accounts/owner/token`, {
      method: 'POST',
      headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(response.status, 200);
    rotated = (await response.json() as { token: string }).token;
    assert.equal((await auth(hub, session)).status, 401, 'rotation invalidates the session immediately');
    const doc = JSON.parse(readFileSync(join(dataDir, 'auth-state.json'), 'utf8')) as { sessions: unknown[] };
    assert.equal(doc.sessions.length, 0, 'the invalidated session is removed from the persisted state');
  } finally {
    await hub.close();
  }

  nowMs += 30_000;
  hub = await createHub(base);
  try {
    assert.equal((await auth(hub, session)).status, 401, 'the invalidated session stays invalid after restart');
    const oldLogin = await login(hub, 'owner-token', totp(SECRET, nowMs));
    assert.equal(oldLogin.status, 401, 'the old account token stays rejected');
    const newLogin = await login(hub, rotated, totp(SECRET, nowMs));
    assert.equal(newLogin.status, 200, 'the rotated token opens a new session');
  } finally {
    await hub.close();
  }
});
