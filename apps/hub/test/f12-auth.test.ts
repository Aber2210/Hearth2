// F12-03 / NFR-S3: TOTP second factor, owner/caregiver/guest RBAC, override audit and revocable tokens.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { base32Encode, base32Decode, hotp, totp, verifyTotp, verifyTotpStep } from '../src/totp.ts';
import { createAuth, type AccountConfig } from '../src/auth.ts';
import { createJournal } from '../src/journal.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import type { Hub } from '../src/server.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';
import { Client } from './client.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const NOW = '2026-12-17T00:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const OWNER_SECRET = 'JBSWY3DPEHPK3PXP';
const OWNER_CODE = totp(OWNER_SECRET, NOW_MS);
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', name: '房主', role: 'owner', token: 'owner-token', totpSecret: OWNER_SECRET },
  { id: 'caregiver', name: '照护者', role: 'caregiver', token: 'care-token' },
  { id: 'guest', name: '访客', role: 'guest', token: 'guest-token' },
];

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f12-auth-'));

const headers = (token: string, code?: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  ...(code === undefined ? {} : { 'x-totp-code': code }),
});

const login = (url: string, token: string, code: string): Promise<Response> =>
  fetch(`${url}/api/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, code }),
  });

async function openOwnerSession(url: string, token: string, code: string): Promise<string> {
  const response = await login(url, token, code);
  assert.equal(response.status, 200, `owner login should open a session (got ${response.status})`);
  const body = await response.json() as { ok: boolean; session: string; role: string; accountId: string; expiresAt: string };
  assert.equal(body.ok, true);
  assert.equal(body.role, 'owner');
  assert.equal(body.accountId, 'owner');
  assert.match(body.session, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(Number.isFinite(Date.parse(body.expiresAt)));
  return body.session;
}

test('F12-03 TOTP matches RFC 4226/6238 vectors and accepts only a one-step window', () => {
  const secret = Buffer.from('12345678901234567890', 'utf8');
  assert.equal(base32Encode(secret), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(base32Decode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'), secret);
  assert.equal(hotp(secret, 1, 6), '287082');
  assert.equal(hotp(secret, 0, 6), '755224');
  assert.equal(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59_000), '287082');
  assert.equal(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 1_111_111_109_000), '081804');
  const generated = totp(OWNER_SECRET, NOW_MS);
  assert.match(generated, /^\d{6}$/);
  assert.equal(verifyTotp(OWNER_SECRET, generated, NOW_MS), true);
  assert.equal(verifyTotp(OWNER_SECRET, generated, NOW_MS + 30_000), true, 'next step accepted');
  assert.equal(verifyTotp(OWNER_SECRET, generated, NOW_MS + 60_000), false, 'outside one-step window');
  assert.equal(verifyTotp(OWNER_SECRET, generated, NOW_MS - 60_000), false);
  assert.equal(verifyTotp(OWNER_SECRET, '000000', NOW_MS), false);
  assert.equal(verifyTotp(OWNER_SECRET, 'abcdef', NOW_MS), false);
  assert.equal(verifyTotp('!!!not-base32!!!', generated, NOW_MS), false);
  assert.equal(verifyTotp(OWNER_SECRET, generated, NOW_MS, { windowSteps: 0 }) && verifyTotp(OWNER_SECRET, generated, NOW_MS + 30_000, { windowSteps: 0 }), false);
  const step = verifyTotpStep(OWNER_SECRET, generated, NOW_MS);
  assert.equal(step, Math.floor(NOW_MS / 30_000), 'the matched counter step is returned for replay checks');
  assert.equal(verifyTotpStep(OWNER_SECRET, generated, NOW_MS + 30_000), Math.floor(NOW_MS / 30_000), 'previous step still matches');
  assert.equal(verifyTotpStep(OWNER_SECRET, '000000', NOW_MS), undefined);
  assert.equal(verifyTotpStep('!!!not-base32!!!', generated, NOW_MS), undefined);
});

test('F12-03 accounts need TOTP for owner, exchange it for a session, enforce roles over HTTP and audit denials', async () => {
  const hub = await createHub({ scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts: ACCOUNTS, now: () => NOW });
  try {
    const noCode = await login(hub.url, 'owner-token', '');
    assert.equal(noCode.status, 401);
    assert.equal(((await noCode.json()) as { error: string }).error, 'totp_required');
    const badCode = await login(hub.url, 'owner-token', '000000');
    assert.equal(badCode.status, 401);
    assert.equal(((await badCode.json()) as { error: string }).error, 'totp_invalid');
    const directCode = await fetch(`${hub.url}/api/health`, { headers: headers('owner-token', OWNER_CODE) });
    assert.equal(directCode.status, 401);
    assert.equal(((await directCode.json()) as { error: string }).error, 'totp_required', 'API requests need a session token, not the raw TOTP code');

    const ownerSession = await openOwnerSession(hub.url, 'owner-token', OWNER_CODE);
    const replay = await login(hub.url, 'owner-token', OWNER_CODE);
    assert.equal(replay.status, 401);
    const replayBody = await replay.json() as { error: string; message: string };
    assert.equal(replayBody.error, 'totp_invalid');
    assert.match(replayBody.message, /已使用/);
    const nextCode = totp(OWNER_SECRET, NOW_MS + 30_000);
    const queryLogin = await fetch(`${hub.url}/api/session?token=owner-token&code=${nextCode}`, { method: 'POST' });
    assert.equal(queryLogin.status, 200, 'POST /api/session also accepts token/code in the query for older clients');
    const queryBody = await queryLogin.json() as { session: string; accountId: string };
    assert.notEqual(queryBody.session, ownerSession);
    assert.equal(queryBody.accountId, 'owner');

    const accounts = await fetch(`${hub.url}/api/accounts`, { headers: headers(ownerSession) });
    assert.equal(accounts.status, 200);
    const listText = await accounts.clone().text();
    assert.equal(listText.includes('owner-token'), false, 'tokens never leak');
    assert.equal(listText.includes(OWNER_SECRET), false, 'TOTP secrets never leak');
    assert.equal(JSON.stringify(hub.journal.read('audit')).includes(ownerSession), false, 'session tokens never enter the audit log');
    const listed = JSON.parse(listText) as { accounts: Array<{ id: string; role: string; totpRequired: boolean; revoked: boolean }> };
    assert.deepEqual(listed.accounts.map((account) => [account.id, account.role, account.totpRequired, account.revoked]), [
      ['owner', 'owner', true, false], ['caregiver', 'caregiver', false, false], ['guest', 'guest', false, false],
    ]);

    assert.equal((await fetch(`${hub.url}/api/health`, { headers: headers('guest-token') })).status, 200, 'guest may read');
    const guestWrite = await fetch(`${hub.url}/api/mode`, { method: 'POST', headers: { ...headers('guest-token'), 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'night' }) });
    assert.equal(guestWrite.status, 403);
    assert.equal(((await guestWrite.json()) as { error: string }).error, 'forbidden');
    const caregiverMode = await fetch(`${hub.url}/api/mode`, { method: 'POST', headers: { ...headers('care-token'), 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'night' }) });
    assert.equal(caregiverMode.status, 403);
    const caregiverConsent = await fetch(`${hub.url}/api/consents`, { method: 'POST', headers: { ...headers('care-token'), 'content-type': 'application/json' }, body: JSON.stringify({ techIds: ['rssi'], grantedBy: '照护者' }) });
    assert.equal(caregiverConsent.status, 403, 'consent grants are owner-only');
    const caregiverAck = await fetch(`${hub.url}/api/alerts/nope/ack`, { method: 'POST', headers: { ...headers('care-token'), 'content-type': 'application/json' }, body: '{}' });
    assert.equal(caregiverAck.status, 404, 'caregiver may acknowledge (then alert simply does not exist)');
    const guestAck = await fetch(`${hub.url}/api/alerts/nope/ack`, { method: 'POST', headers: { ...headers('guest-token'), 'content-type': 'application/json' }, body: '{}' });
    assert.equal(guestAck.status, 403);

    const ownerMode = await fetch(`${hub.url}/api/mode`, { method: 'POST', headers: { ...headers(ownerSession), 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'night' }) });
    assert.equal(ownerMode.status, 200);
    assert.equal(hub.driver.mode, 'night');
    const queryCodeOnApi = await fetch(`${hub.url}/api/health?code=${nextCode}&token=owner-token`);
    assert.equal(queryCodeOnApi.status, 401, 'a raw TOTP code on ordinary API routes is not accepted');
    assert.equal(((await queryCodeOnApi.json()) as { error: string }).error, 'totp_required');
    const openedAudit = hub.journal.read('audit').filter((line) => line.kind === 'auth.session_opened');
    assert.equal(openedAudit.length, 2, 'both owner logins are audited without the token');
    assert.ok(openedAudit.every((line) => line.data.role === 'owner' && line.data.accountId === 'owner'));

    const denied = hub.journal.read('audit').filter((line) => line.kind === 'authz.denied');
    assert.ok(denied.some((line) => line.data.role === 'guest' && line.data.action === 'mode.set'));
    assert.ok(denied.some((line) => line.data.role === 'caregiver' && line.data.action === 'mode.set'));
    assert.ok(denied.some((line) => line.data.role === 'caregiver' && line.data.action === 'consents.write'));
    assert.ok(denied.some((line) => line.data.role === 'guest' && line.data.action === 'alert.ack'));
  } finally {
    await hub.close();
  }
});

test('F12-03 WSS roles: owner needs TOTP, guest/caregiver are refused and denied commands are audited', async () => {
  const hub = await createHub({ scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts: ACCOUNTS, now: () => NOW });
  const clients: Client[] = [];
  try {
    const missing = await Client.watch(hub.wsUrl, 'owner-missing', { token: 'owner-token' });
    assert.equal(missing.inbox[0]?.type === 'error' && missing.inbox[0].code, 'totp_required');
    assert.equal(await missing.closed, 4001);
    const wrong = await Client.watch(hub.wsUrl, 'owner-wrong', { token: 'owner-token', code: '000000' });
    assert.equal(wrong.inbox[0]?.type === 'error' && wrong.inbox[0].code, 'totp_invalid');
    assert.equal(await wrong.closed, 4001);

    const owner = await Client.watch(hub.wsUrl, 'owner', { token: 'owner-token', code: OWNER_CODE });
    clients.push(owner);
    assert.ok(owner.inbox[0]?.type === 'welcome' && owner.inbox[0].role === 'owner');
    const ownerSession = owner.inbox[0].session;
    assert.match(ownerSession ?? '', /^[A-Za-z0-9_-]{43}$/, 'a TOTP WebSocket login receives a session token in its welcome');
    owner.send({ type: 'mode.set', mode: 'care' });
    await owner.until((m) => m.type === 'state' && m.snapshot.mode === 'care');

    const replayWs = await Client.watch(hub.wsUrl, 'owner-replay', { token: 'owner-token', code: OWNER_CODE });
    assert.equal(replayWs.inbox[0]?.type === 'error' && replayWs.inbox[0].code, 'totp_invalid');
    assert.equal(await replayWs.closed, 4001, 'the same TOTP code cannot open a second session');

    const sessionWs = await Client.watch(hub.wsUrl, 'owner-session', { token: ownerSession });
    clients.push(sessionWs);
    assert.ok(sessionWs.inbox[0]?.type === 'welcome' && sessionWs.inbox[0].role === 'owner');
    assert.equal(sessionWs.inbox[0]?.session, ownerSession, 'reconnecting with the session token keeps it');
    const apiWithSession = await fetch(`${hub.url}/api/health`, { headers: headers(ownerSession ?? '') });
    assert.equal(apiWithSession.status, 200, 'the session token authenticates ordinary API calls without a TOTP code');

    const caregiver = await Client.watch(hub.wsUrl, 'care', { token: 'care-token' });
    clients.push(caregiver);
    assert.ok(caregiver.inbox[0]?.type === 'welcome' && caregiver.inbox[0].role === 'caregiver');
    caregiver.send({ type: 'drill.start', drillId: 'fall-living-room' });
    const denied = await caregiver.until((m) => m.type === 'error');
    assert.ok(denied.type === 'error' && denied.code === 'refused' && denied.message.includes('权限不足'));
    assert.equal(hub.driver.drill, undefined, 'caregiver could not start a drill');

    const guest = await Client.watch(hub.wsUrl, 'guest', { token: 'guest-token' });
    clients.push(guest);
    assert.ok(guest.inbox[0]?.type === 'welcome' && guest.inbox[0].role === 'guest');
    guest.send({ type: 'mode.set', mode: 'away' });
    const guestDenied = await guest.until((m) => m.type === 'error');
    assert.ok(guestDenied.type === 'error' && guestDenied.message.includes('权限不足'));

    const audit = hub.journal.read('audit');
    assert.ok(audit.some((line) => line.kind === 'authz.denied' && line.data.role === 'caregiver' && line.data.action === 'drill.start'));
    assert.ok(audit.some((line) => line.kind === 'authz.denied' && line.data.role === 'guest' && line.data.action === 'mode.set'));
    assert.equal(hub.journal.verify('audit'), true);
  } finally {
    for (const client of clients) client.drop();
    await hub.close();
  }
});

test('F12-03 revoking a token kicks live sessions, blocks new logins/API and survives restart', async () => {
  const dataDir = freshDir();
  let nowMs = NOW_MS;
  const options = { scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, now: () => new Date(nowMs).toISOString() };
  let hub: Hub = await createHub(options);
  let caregiver: Client | undefined;
  try {
    const ownerSession = await openOwnerSession(hub.url, 'owner-token', OWNER_CODE);
    caregiver = await Client.watch(hub.wsUrl, 'care-live', { token: 'care-token' });
    assert.ok(caregiver.inbox[0]?.type === 'welcome');

    assert.equal((await fetch(`${hub.url}/api/accounts/caregiver/revoke`, { method: 'POST', headers: { ...headers('guest-token'), 'content-type': 'application/json' }, body: '{}' })).status, 403);
    const revoked = await fetch(`${hub.url}/api/accounts/caregiver/revoke`, {
      method: 'POST', headers: { ...headers(ownerSession), 'content-type': 'application/json' }, body: JSON.stringify({ by: '房主' }),
    });
    assert.equal(revoked.status, 200);
    const body = await revoked.json() as { account: { revoked: boolean; revokedBy: string } };
    assert.equal(body.account.revoked, true);
    // The body still names a person, but the revoker is now the authenticated account, never a request field.
    assert.equal(body.account.revokedBy, 'owner');
    assert.equal(await caregiver.closed, 4003, 'live session is closed on revocation');

    const refusedHttp = await fetch(`${hub.url}/api/health`, { headers: headers('care-token') });
    assert.equal(refusedHttp.status, 401);
    assert.equal(((await refusedHttp.json()) as { error: string }).error, 'revoked');
    const refusedWs = await Client.watch(hub.wsUrl, 'care-again', { token: 'care-token' });
    assert.equal(refusedWs.inbox[0]?.type === 'error' && refusedWs.inbox[0].code, 'revoked');
    assert.equal(await refusedWs.closed, 4003);
    assert.equal((await fetch(`${hub.url}/api/accounts/nope/revoke`, { method: 'POST', headers: { ...headers(ownerSession), 'content-type': 'application/json' }, body: '{}' })).status, 404);

    const audit = hub.journal.read('audit');
    assert.ok(audit.some((line) => line.kind === 'token.revoked' && line.data.id === 'caregiver' && line.data.by === 'owner'));
    assert.ok(audit.some((line) => line.kind === 'authz.denied' && line.data.action === 'accounts.revoke' && line.data.role === 'guest'));

    await hub.close();
    nowMs += 30_000;
    hub = await createHub(options);
    assert.equal((await fetch(`${hub.url}/api/health`, { headers: headers(ownerSession) })).status, 200, 'sessions persist across restart');
    const restartedSession = await openOwnerSession(hub.url, 'owner-token', totp(OWNER_SECRET, nowMs));
    const restored = await fetch(`${hub.url}/api/accounts`, { headers: headers(restartedSession) });
    const listed = await restored.json() as { accounts: Array<{ id: string; revoked: boolean }> };
    assert.equal(listed.accounts.find((account) => account.id === 'caregiver')?.revoked, true);
    const stillRevoked = await Client.watch(hub.wsUrl, 'care-after-restart', { token: 'care-token' });
    assert.equal(stillRevoked.inbox[0]?.type === 'error' && stillRevoked.inbox[0].code, 'revoked');
    const verify = await fetch(`${hub.url}/api/audit/verify`, { headers: headers(restartedSession) }).then((r) => r.json()) as { ok: boolean };
    assert.equal(verify.ok, true);
  } finally {
    caregiver?.drop();
    await hub.close();
  }
});

test('F12-03 TOTP replay, session expiry and failure lockout are enforced with configurable limits', async () => {
  const dataDir = freshDir();
  let nowMs = NOW_MS;
  const hub = await createHub({
    scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS,
    now: () => new Date(nowMs).toISOString(),
    auth: { sessionTtlMs: 60_000, maxFailures: 3, failureWindowMs: 120_000, lockoutMs: 30_000 },
  });
  const loginAt = (code: string): Promise<Response> => login(hub.url, 'owner-token', code);
  const codeAt = (ms: number): string => {
    const value = totp(OWNER_SECRET, ms);
    return value === '000000' ? '111111' : value;
  };
  try {
    const code0 = codeAt(nowMs);
    const first = await openOwnerSession(hub.url, 'owner-token', code0);
    assert.equal((await loginAt(code0)).status, 401, 'the same code cannot be used twice');

    nowMs += 30_000;
    const replayLater = await loginAt(code0);
    assert.equal(replayLater.status, 401);
    assert.match(((await replayLater.json()) as { message: string }).message, /已使用/);

    const code1 = codeAt(nowMs);
    const second = await openOwnerSession(hub.url, 'owner-token', code1);
    assert.notEqual(second, first);
    assert.equal((await fetch(`${hub.url}/api/health`, { headers: headers(first) })).status, 200);

    nowMs += 30_000;
    const expired = await fetch(`${hub.url}/api/health`, { headers: headers(first) });
    assert.equal(expired.status, 401);
    const expiredBody = await expired.json() as { error: string; message: string };
    assert.equal(expiredBody.error, 'unauthorized');
    assert.match(expiredBody.message, /过期/);
    assert.equal((await fetch(`${hub.url}/api/health`, { headers: headers(second) })).status, 200, 'a newer session is still valid');

    const wrong = codeAt(nowMs) === '000000' ? '111111' : '000000';
    for (let i = 0; i < 3; i++) {
      const bad = await loginAt(wrong);
      assert.equal(bad.status, 401);
      assert.equal(((await bad.json()) as { error: string }).error, 'totp_invalid');
    }
    const locked = await loginAt(codeAt(nowMs));
    assert.equal(locked.status, 429);
    const lockedBody = await locked.json() as { error: string; message: string };
    assert.equal(lockedBody.error, 'locked');
    assert.match(lockedBody.message, /秒后再试/);
    assert.equal((await fetch(`${hub.url}/api/health`, { headers: headers(second) })).status, 200, 'lockout does not revoke existing sessions');

    nowMs += 30_000;
    const unlocked = await loginAt(codeAt(nowMs - 30_000));
    assert.equal(unlocked.status, 200, 'after the lockout expires the same unconsumed code can be used');
    const authAudit = hub.journal.read('audit');
    assert.ok(authAudit.some((line) => line.kind === 'api.refused' && line.data.reason === 'locked' && line.data.path === '/api/session'));
    assert.ok(authAudit.filter((line) => line.kind === 'auth.session_opened').length >= 3);
    assert.equal(hub.journal.verify('audit'), true);
  } finally {
    await hub.close();
  }
});

test('F12-03 a revocation whose audit line cannot be written is reported as failed while the token stays revoked', () => {
  const accounts: AccountConfig[] = [{ id: 'aide', name: '助手', role: 'caregiver', token: 'aide-token' }];
  const working = createAuth(createJournal(mkdtempSync(join(tmpdir(), 'hearth-f12-auth-'))), { accounts });
  assert.equal(working.revokeAccount('aide', 'owner'), true);
  assert.equal(working.revokeAccount('nobody', 'owner'), false, 'an unknown account is not revoked');
  const broken = createAuth(createJournal(mkdtempSync(join(tmpdir(), 'hearth-f12-auth-')), () => { throw new Error('clock broken'); }), { accounts });
  assert.equal(broken.revokeAccount('aide', 'owner'), false, 'a revocation without an audit trail is a failure');
  assert.equal(broken.isRevoked('aide'), true, 'the revocation itself still stands');
});
