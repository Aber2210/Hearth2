// F12-03 账号在线管理：所有者新建账号、改角色/名称、轮换令牌与 TOTP 密钥、凭据哈希持久化与重启合并、RBAC 与最后所有者保护。
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AccountCreateResponseSchema, AccountTotpResponseSchema, AccountTokenResponseSchema } from '@hearth/protocol';
import { parseCredentialsKey } from '../src/accountStore.ts';
import type { AccountConfig } from '../src/auth.ts';
import { totp } from '../src/totp.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { type Hub } from '../src/server.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';
import { Client } from './client.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const NOW_MS = Date.parse('2026-12-17T00:00:00.000Z');
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', name: '房主', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', name: '照护者', role: 'caregiver', token: 'care-token' },
  { id: 'guest', name: '访客', role: 'guest', token: 'guest-token' },
];
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f12-accounts-'));

const call = (hub: Hub, path: string, token: string, method: 'GET' | 'POST' = 'GET', body?: unknown): Promise<Response> =>
  fetch(`${hub.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const login = (hub: Hub, token: string, code: string): Promise<Response> =>
  fetch(`${hub.url}/api/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, code }),
  });

test('F12-03 owner can create accounts online, rotate credentials, and everything survives a restart hashed on disk', async () => {
  const dataDir = freshDir();
  let nowMs = NOW_MS;
  const options = { scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, now: () => new Date(nowMs).toISOString() };
  let hub: Hub = await createHub(options);
  let nurseToken = '';
  let nurseSecret = '';
  let rotatedToken = '';
  try {
    const created = await call(hub, '/api/accounts', 'owner-token', 'POST', {
      id: 'nurse', name: '护理员', role: 'caregiver', totpEnabled: true,
    });
    assert.equal(created.status, 200);
    const body = AccountCreateResponseSchema.parse(await created.json());
    nurseToken = body.token;
    nurseSecret = body.totpSecret ?? '';
    assert.match(nurseToken, /^[A-Za-z0-9_-]{43}$/);
    assert.ok(nurseSecret.length >= 16, 'TOTP secret is returned once on creation');
    assert.deepEqual(
      { id: body.account.id, name: body.account.name, role: body.account.role, totpRequired: body.account.totpRequired, revoked: body.account.revoked },
      { id: 'nurse', name: '护理员', role: 'caregiver', totpRequired: true, revoked: false },
    );

    const listedText = await (await call(hub, '/api/accounts', 'owner-token')).text();
    assert.equal(listedText.includes(nurseToken), false, 'tokens never appear in account listings');
    assert.equal(listedText.includes(nurseSecret), false, 'TOTP secrets never appear in account listings');
    assert.equal((await call(hub, '/api/health', nurseToken)).status, 401, 'new TOTP account needs a code + session');

    nowMs += 30_000;
    const opened = await login(hub, nurseToken, totp(nurseSecret, nowMs));
    assert.equal(opened.status, 200);
    const nurseSession = (await opened.json() as { session: string }).session;
    assert.equal((await call(hub, '/api/health', nurseSession)).status, 200);

    const updated = await call(hub, '/api/accounts/nurse/update', 'owner-token', 'POST', { name: '夜班护理员', role: 'owner' });
    assert.equal(updated.status, 200);
    const updatedBody = await updated.json() as { account: { name: string; role: string } };
    assert.deepEqual([updatedBody.account.name, updatedBody.account.role], ['夜班护理员', 'owner']);

    nowMs += 30_000;
    const rotated = await call(hub, '/api/accounts/nurse/token', 'owner-token', 'POST', {});
    assert.equal(rotated.status, 200);
    const rotatedBody = AccountTokenResponseSchema.parse(await rotated.json());
    rotatedToken = rotatedBody.token;
    assert.notEqual(rotatedToken, nurseToken);
    assert.equal((await call(hub, '/api/health', nurseSession)).status, 401, 'rotating a token invalidates its sessions');
    assert.equal((await call(hub, '/api/health', nurseToken)).status, 401, 'the old token stops working');
    assert.equal((await call(hub, '/api/health', 'owner-token')).status, 200, 'other accounts are untouched');

    const credentialsPath = join(dataDir, 'credentials.json');
    assert.equal(existsSync(credentialsPath), true);
    const storedText = readFileSync(credentialsPath, 'utf8');
    for (const secret of [nurseToken, rotatedToken, 'owner-token', 'care-token', 'guest-token']) {
      assert.equal(storedText.includes(secret), false, 'plaintext tokens are never persisted');
    }
    assert.match(storedText, /"tokenHash": "[0-9a-f]{64}"/);
    assert.equal(storedText.includes(nurseSecret), true, 'TOTP secret is stored in the credentials file (documented deviation)');

    const auditText = JSON.stringify(hub.journal.read('audit'));
    for (const secret of [nurseToken, rotatedToken, nurseSecret]) {
      assert.equal(auditText.includes(secret), false, 'tokens and TOTP secrets never enter the audit log');
    }
    const kinds = new Set(hub.journal.read('audit').map((line) => line.kind));
    for (const kind of ['account.created', 'account.updated', 'account.token_rotated']) assert.equal(kinds.has(kind), true, `audit has ${kind}`);
    assert.equal(hub.journal.verify('audit'), true);
  } finally {
    await hub.close();
  }

  nowMs += 120_000;
  hub = await createHub(options);
  try {
    const listed = await (await call(hub, '/api/accounts', 'owner-token')).json() as {
      accounts: Array<{ id: string; name?: string; role: string; totpRequired: boolean }>;
    };
    const nurse = listed.accounts.find((account) => account.id === 'nurse');
    assert.deepEqual(
      nurse === undefined ? undefined : [nurse.name, nurse.role, nurse.totpRequired],
      ['夜班护理员', 'owner', true],
      'created/updated account survives restart',
    );
    assert.equal((await call(hub, '/api/accounts', 'owner-token')).status, 200, 'config owner token still verifies against its stored hash');
    const relogin = await login(hub, rotatedToken, totp(nurseSecret, nowMs));
    assert.equal(relogin.status, 200, 'rotated token and TOTP secret work after restart');
    const reloginSession = (await relogin.json() as { session: string }).session;
    assert.equal((await call(hub, '/api/health', reloginSession)).status, 200);
    assert.equal((await call(hub, '/api/health', nurseToken)).status, 401);
  } finally {
    await hub.close();
  }
});

test('F12-03 TOTP actions rotate/disable correctly and account validation errors are explicit', async () => {
  const dataDir = freshDir();
  let nowMs = NOW_MS;
  const hub = await createHub({
    scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, now: () => new Date(nowMs).toISOString(),
  });
  try {
    const created = await call(hub, '/api/accounts', 'owner-token', 'POST', { id: 'aide', role: 'caregiver' });
    assert.equal(created.status, 200);
    const aide = AccountCreateResponseSchema.parse(await created.json());
    assert.equal(aide.totpSecret, undefined);
    assert.equal((await call(hub, '/api/health', aide.token)).status, 200, 'no-TOTP account token works directly');

    assert.equal((await call(hub, '/api/accounts', 'owner-token', 'POST', { id: 'aide', role: 'guest' })).status, 409);
    assert.equal((await call(hub, '/api/accounts', 'owner-token', 'POST', { id: 'has space', role: 'guest' })).status, 400);
    assert.equal((await call(hub, '/api/accounts', 'owner-token', 'POST', { id: 'x', role: 'admin' })).status, 400);
    assert.equal((await call(hub, '/api/accounts/nope/update', 'owner-token', 'POST', { role: 'guest' })).status, 404);
    assert.equal((await call(hub, '/api/accounts/aide/update', 'owner-token', 'POST', { role: 'admin' })).status, 400);
    assert.equal((await call(hub, '/api/accounts/aide/totp', 'owner-token', 'POST', { action: 'disable' })).status, 400, 'cannot disable when not enabled');

    const enabled = await call(hub, '/api/accounts/aide/totp', 'owner-token', 'POST', { action: 'enable' });
    assert.equal(enabled.status, 200);
    const enabledBody = AccountTotpResponseSchema.parse(await enabled.json());
    const firstSecret = enabledBody.totpSecret ?? '';
    assert.ok(firstSecret.length >= 16);
    assert.equal(enabledBody.account.totpRequired, true);
    assert.equal((await call(hub, '/api/health', aide.token)).status, 401);
    assert.equal((await call(hub, '/api/accounts/aide/totp', 'owner-token', 'POST', { action: 'enable' })).status, 400, 'already enabled');

    nowMs += 30_000;
    const firstLogin = await login(hub, aide.token, totp(firstSecret, nowMs));
    assert.equal(firstLogin.status, 200);
    const firstSession = (await firstLogin.json() as { session: string }).session;

    nowMs += 30_000;
    const rolled = await call(hub, '/api/accounts/aide/totp', 'owner-token', 'POST', { action: 'rotate' });
    assert.equal(rolled.status, 200);
    const secondSecret = AccountTotpResponseSchema.parse(await rolled.json()).totpSecret ?? '';
    assert.notEqual(secondSecret, firstSecret);
    assert.equal((await call(hub, '/api/health', firstSession)).status, 401, 'rotating TOTP invalidates old sessions');

    nowMs += 30_000;
    const oldSecretLogin = await login(hub, aide.token, totp(firstSecret, nowMs));
    assert.equal(oldSecretLogin.status, 401, 'the old TOTP secret stops working');
    const newSecretLogin = await login(hub, aide.token, totp(secondSecret, nowMs));
    assert.equal(newSecretLogin.status, 200);
    const secondSession = (await newSecretLogin.json() as { session: string }).session;

    assert.equal((await call(hub, '/api/accounts/aide/totp', 'owner-token', 'POST', { action: 'disable' })).status, 200);
    assert.equal((await call(hub, '/api/health', secondSession)).status, 401, 'disabling TOTP invalidates old sessions');
    assert.equal((await call(hub, '/api/health', aide.token)).status, 200, 'without TOTP the token works again');

    const cleared = await call(hub, '/api/accounts/aide/update', 'owner-token', 'POST', { name: null });
    assert.equal(cleared.status, 200);
    assert.equal((await cleared.json() as { account: { name?: string } }).account.name, undefined);
    const kinds = new Set(hub.journal.read('audit').map((line) => line.kind));
    for (const kind of ['account.totp_enabled', 'account.totp_rotated', 'account.totp_disabled']) assert.equal(kinds.has(kind), true, `audit has ${kind}`);
    assert.equal(hub.journal.verify('audit'), true);
  } finally {
    await hub.close();
  }
});

test('F12-03 account lifecycle is owner-only, keeps the last owner, kicks rotated sockets, and is unavailable in legacy mode', async () => {
  const hub = await createHub({ scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts: ACCOUNTS, now: () => new Date(NOW_MS).toISOString() });
  try {
    for (const token of ['care-token', 'guest-token']) {
      assert.equal((await call(hub, '/api/accounts', token, 'POST', { id: 'x', role: 'guest' })).status, 403);
      assert.equal((await call(hub, '/api/accounts/caregiver/update', token, 'POST', { role: 'guest' })).status, 403);
      assert.equal((await call(hub, '/api/accounts/caregiver/token', token, 'POST', {})).status, 403);
      assert.equal((await call(hub, '/api/accounts/caregiver/totp', token, 'POST', { action: 'enable' })).status, 403);
    }
    assert.equal((await call(hub, '/api/accounts/owner/update', 'owner-token', 'POST', { role: 'caregiver' })).status, 400, 'cannot demote the last owner');
    assert.equal((await call(hub, '/api/accounts/owner/update', 'owner-token', 'POST', { role: 'caregiver' })).status, 400);
    const demoteBody = await call(hub, '/api/accounts/owner/update', 'owner-token', 'POST', { role: 'caregiver' }).then((r) => r.json()) as { error: string };
    assert.equal(demoteBody.error, 'last_owner');
    assert.equal((await call(hub, '/api/accounts/owner/revoke', 'owner-token', 'POST', {})).status, 400, 'cannot revoke the last owner');

    const second = AccountCreateResponseSchema.parse(await (await call(hub, '/api/accounts', 'owner-token', 'POST', { id: 'owner2', name: '第二房主', role: 'owner' })).json());
    assert.equal((await call(hub, '/api/accounts/owner/update', 'owner-token', 'POST', { role: 'caregiver' })).status, 200, 'demoting is fine while another owner exists');
    const lastOwner = await call(hub, '/api/accounts/owner2/revoke', second.token, 'POST', {});
    assert.equal(lastOwner.status, 400, 'cannot revoke the last remaining owner');
    assert.equal((await lastOwner.json() as { error: string }).error, 'last_owner');
    assert.equal((await call(hub, '/api/accounts', 'owner-token', 'POST', { id: 'x', role: 'guest' })).status, 403, 'demoted owner lost accounts.write');

    const watcher = await Client.watch(hub.wsUrl, 'aide-live', { token: 'care-token' });
    assert.ok(watcher.inbox[0]?.type === 'welcome');
    assert.equal((await call(hub, '/api/accounts/caregiver/token', second.token, 'POST', {})).status, 200, 'owner2 can rotate caregiver token');
    assert.equal(await watcher.closed, 4003, 'live sockets for the rotated account are closed');
    assert.equal((await call(hub, '/api/accounts', 'care-token')).status, 401, 'old caregiver token is rejected');
  } finally {
    await hub.close();
  }

  const legacy = await createHub({ scene, plan, dataDir: freshDir(), port: 0, clock: false, token: 'solo-token' });
  try {
    const response = await call(legacy, '/api/accounts', 'solo-token', 'POST', { id: 'nurse', role: 'caregiver' });
    assert.equal(response.status, 400);
    assert.equal((await response.json() as { error: string }).error, 'unavailable');
  } finally {
    await legacy.close();
  }
});

test('F12-03 TOTP secrets are AES-256-GCM encrypted at rest with a credentials key and startup fails closed without it', async () => {
  const dataDir = freshDir();
  const key = randomBytes(32);
  const keyB64 = key.toString('base64url');
  const keyHex = key.toString('hex');
  assert.deepEqual(parseCredentialsKey(keyB64), key);
  assert.deepEqual(parseCredentialsKey(keyHex), key);
  assert.deepEqual(parseCredentialsKey(key), key);
  assert.throws(() => parseCredentialsKey('short'), /32 字节/);
  assert.throws(() => parseCredentialsKey('x'.repeat(63)), /32 字节/);
  assert.throws(() => parseCredentialsKey('!'.repeat(64)), /32 字节/);

  let nowMs = NOW_MS;
  const base = { scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, now: () => new Date(nowMs).toISOString() };
  let hub: Hub = await createHub({ ...base, credentialsKey: keyB64 });
  let token = '';
  let secret = '';
  let firstIv = '';
  try {
    const created = AccountCreateResponseSchema.parse(await (await call(hub, '/api/accounts', 'owner-token', 'POST', {
      id: 'nurse', role: 'caregiver', totpEnabled: true,
    })).json());
    token = created.token;
    secret = created.totpSecret ?? '';
    assert.ok(secret.length >= 16, 'plaintext secret is returned once');
    const file = readFileSync(join(dataDir, 'credentials.json'), 'utf8');
    assert.equal(file.includes(secret), false, 'the TOTP secret is not stored in plaintext');
    const doc = JSON.parse(file) as { accounts: Array<Record<string, unknown>> };
    const nurse = doc.accounts.find((account) => account.id === 'nurse');
    assert.ok(nurse);
    assert.equal('totpSecret' in nurse, false);
    const encrypted = nurse.totpSecretEnc as { alg: string; iv: string; tag: string; ct: string };
    assert.equal(encrypted.alg, 'aes-256-gcm');
    assert.deepEqual([encrypted.iv.length > 0, encrypted.tag.length > 0, encrypted.ct.length > 0], [true, true, true]);
    firstIv = encrypted.iv;
    nowMs += 30_000;
    assert.equal((await login(hub, token, totp(secret, nowMs))).status, 200, 'the decrypted secret still verifies TOTP');
  } finally {
    await hub.close();
  }

  nowMs += 60_000;
  await assert.rejects(() => createHub({ ...base }), /TOTP 密钥已加密|HEARTH_CREDENTIAL_KEY/, 'missing key fails closed');
  await assert.rejects(
    () => createHub({ ...base, credentialsKey: randomBytes(32).toString('base64url') }),
    /解密失败|密钥不匹配/,
    'wrong key fails closed',
  );
  hub = await createHub({ ...base, credentialsKey: keyHex });
  try {
    const relogin = await login(hub, token, totp(secret, nowMs));
    assert.equal(relogin.status, 200, 'the same key decrypts after restart');
    const session = (await relogin.json() as { session: string }).session;
    assert.equal((await call(hub, '/api/health', session)).status, 200);
    const rotated = await call(hub, '/api/accounts/nurse/token', 'owner-token', 'POST', {});
    assert.equal(rotated.status, 200);
    const fileAfter = readFileSync(join(dataDir, 'credentials.json'), 'utf8');
    assert.equal(fileAfter.includes(secret), false, 're-saving keeps the secret encrypted');
    const docAfter = JSON.parse(fileAfter) as { accounts: Array<{ id: string; totpSecretEnc?: { iv: string } }> };
    const encryptedAfter = docAfter.accounts.find((account) => account.id === 'nurse')?.totpSecretEnc;
    assert.ok(encryptedAfter);
    assert.notEqual(encryptedAfter.iv, firstIv, 'each save uses a fresh random IV');
  } finally {
    await hub.close();
  }
});

test('F12-03 credentials key rotation re-encrypts TOTP secrets with the new key and old keys stop being usable', async () => {
  const dataDir = freshDir();
  const oldKey = randomBytes(32);
  const newKey = randomBytes(32);
  const oldKeyB64 = oldKey.toString('base64url');
  const newKeyB64 = newKey.toString('base64url');
  let nowMs = NOW_MS;
  const base = { scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, now: () => new Date(nowMs).toISOString() };
  const credentialsPath = join(dataDir, 'credentials.json');

  let hub: Hub = await createHub({ ...base, credentialsKey: oldKeyB64 });
  let token = '';
  let secret = '';
  try {
    const created = AccountCreateResponseSchema.parse(await (await call(hub, '/api/accounts', 'owner-token', 'POST', {
      id: 'nurse', role: 'caregiver', totpEnabled: true,
    })).json());
    token = created.token;
    secret = created.totpSecret ?? '';
    const file = readFileSync(credentialsPath, 'utf8');
    assert.equal(file.includes(secret), false, 'secret is encrypted with the old key');
  } finally {
    await hub.close();
  }

  nowMs += 30_000;
  await assert.rejects(
    () => createHub({ ...base, credentialsOldKeys: [oldKeyB64] }),
    /必须同时提供新凭据密钥/,
    'old keys without a current key are rejected',
  );
  await assert.rejects(
    () => createHub({ ...base, credentialsKey: newKeyB64, credentialsOldKeys: ['not-a-key'] }),
    /32 字节/,
    'malformed old keys are rejected',
  );

  const fileBefore = readFileSync(credentialsPath, 'utf8');
  hub = await createHub({ ...base, credentialsKey: newKeyB64, credentialsOldKeys: [randomBytes(32).toString('base64url'), oldKeyB64] });
  try {
    const login1 = await login(hub, token, totp(secret, nowMs));
    assert.equal(login1.status, 200, 'startup with the new key and an old rotation key decrypts the secret');
    const fileAfter = readFileSync(credentialsPath, 'utf8');
    assert.notEqual(fileAfter, fileBefore, 'the credentials file was rewritten during rotation');
    assert.equal(fileAfter.includes(secret), false, 'rewritten file keeps the secret encrypted');
    const doc = JSON.parse(fileAfter) as { accounts: Array<{ id: string; totpSecret?: string; totpSecretEnc?: unknown }> };
    const nurse = doc.accounts.find((account) => account.id === 'nurse');
    assert.ok(nurse?.totpSecretEnc !== undefined && nurse.totpSecret === undefined);
  } finally {
    await hub.close();
  }

  nowMs += 30_000;
  await assert.rejects(
    () => createHub({ ...base, credentialsKey: oldKeyB64 }),
    /解密失败|密钥不匹配/,
    'only the old key fails after the one-time re-encryption',
  );
  const beforePlainRestart = readFileSync(credentialsPath, 'utf8');
  hub = await createHub({ ...base, credentialsKey: newKeyB64 });
  try {
    const login2 = await login(hub, token, totp(secret, nowMs));
    assert.equal(login2.status, 200, 'the new key alone works afterwards');
    assert.equal(
      readFileSync(credentialsPath, 'utf8'), beforePlainRestart,
      'a plain restart with the matching key does not rewrite the file',
    );
  } finally {
    await hub.close();
  }
});

test('F12-03 plaintext TOTP credentials are upgraded to encrypted on startup with a credentials key', async () => {
  const dataDir = freshDir();
  const key = randomBytes(32);
  const keyB64 = key.toString('base64url');
  let nowMs = NOW_MS;
  const base = { scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, now: () => new Date(nowMs).toISOString() };
  const credentialsPath = join(dataDir, 'credentials.json');
  let token = '';
  let secret = '';

  let hub: Hub = await createHub({ ...base });
  try {
    const created = AccountCreateResponseSchema.parse(await (await call(hub, '/api/accounts', 'owner-token', 'POST', {
      id: 'nurse', role: 'caregiver', totpEnabled: true,
    })).json());
    token = created.token;
    secret = created.totpSecret ?? '';
    assert.equal(readFileSync(credentialsPath, 'utf8').includes(secret), true, 'without a key the secret is stored in plaintext');
  } finally {
    await hub.close();
  }

  nowMs += 30_000;
  hub = await createHub({ ...base, credentialsKey: keyB64 });
  try {
    const file = readFileSync(credentialsPath, 'utf8');
    assert.equal(file.includes(secret), false, 'startup with a key migrates the plaintext secret to ciphertext');
    const doc = JSON.parse(file) as { accounts: Array<{ id: string; totpSecret?: string; totpSecretEnc?: unknown }> };
    const nurse = doc.accounts.find((account) => account.id === 'nurse');
    assert.ok(nurse?.totpSecretEnc !== undefined && nurse.totpSecret === undefined);
    assert.equal((await login(hub, token, totp(secret, nowMs))).status, 200, 'the migrated secret still verifies TOTP');
  } finally {
    await hub.close();
  }

  nowMs += 30_000;
  await assert.rejects(() => createHub({ ...base }), /TOTP 密钥已加密/, 'after migration a key is required');
  await assert.rejects(() => createHub({ ...base, credentialsKey: randomBytes(32).toString('base64url') }), /解密失败/);
  hub = await createHub({ ...base, credentialsKey: keyB64, credentialsOldKeys: [keyB64] });
  try {
    const response = await login(hub, token, totp(secret, nowMs));
    assert.equal(response.status, 200, 'using the current key as an old key is a harmless no-op');
  } finally {
    await hub.close();
  }
});

/** A promise that gives up after `ms`; a socket that never closes must not hang the file. */
const within = <T>(promise: Promise<T>, fallback: T, ms = 2_000): Promise<T> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then((value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });

const auditData = (dataDir: string, kind: string): Array<Record<string, unknown>> =>
  readFileSync(join(dataDir, 'audit.jsonl'), 'utf8').split('\n').filter(Boolean)
    .map((line) => JSON.parse(line) as { kind: string; data: Record<string, unknown> })
    .filter((entry) => entry.kind === kind).map((entry) => entry.data);

test('F12-03 a role change closes the live sockets of that account', async () => {
  const hub = await createHub({ scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts: ACCOUNTS, now: () => new Date(NOW_MS).toISOString() });
  try {
    const watcher = await Client.watch(hub.wsUrl, 'aide-role', { token: 'care-token' });
    assert.equal(watcher.inbox[0]?.type, 'welcome');
    assert.equal((await call(hub, '/api/accounts/caregiver/update', 'owner-token', 'POST', { role: 'guest' })).status, 200);
    assert.equal(await within(watcher.closed, -1), 4003, 'a demoted account loses its live socket');
  } finally {
    await hub.close();
  }
});

test('F12-03 the revoker of an account is the authenticated account, never a body field', async () => {
  const dataDir = freshDir();
  const hub = await createHub({ scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, now: () => new Date(NOW_MS).toISOString() });
  try {
    assert.equal((await call(hub, '/api/accounts/guest/revoke', 'owner-token', 'POST', { by: 'spoofed-operator' })).status, 200);
    assert.deepEqual(auditData(dataDir, 'token.revoked').map((entry) => [entry.id, entry.by]), [['guest', 'owner']]);
  } finally {
    await hub.close();
  }
});

test('F12-03 an internal failure answers 500 without echoing the error and is audited', async () => {
  const dataDir = freshDir();
  const hub = await createHub({ scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, now: () => new Date(NOW_MS).toISOString() });
  try {
    const response = await call(hub, '/api/accounts/%E0%A4%A/token', 'owner-token', 'POST', {});
    const body = await response.json() as { error: string; message: string };
    assert.deepEqual([response.status, body.error, body.message], [500, 'internal_error', '请求无法处理']);
    assert.equal(auditData(dataDir, 'api.error').length, 1, 'the failure leaves a trace');
  } finally {
    await hub.close();
  }
});
