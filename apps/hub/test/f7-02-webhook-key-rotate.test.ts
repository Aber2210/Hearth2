// F7-02 / NFR-S Webhook 签名密钥在线轮换与持久化：服务轮换/文件/审计、网关 owner API 与重启后文件覆盖配置。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NotifyWebhookKeyRotateResponseSchema, type AlertRecord } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';
import { signWebhookPayload } from '../src/webhookSign.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-keyrot-'));
const hookChannels = (target: string) => [
  { id: 'in-app', kind: 'in_app' as const, enabled: true, minSeverity: 'severe' as const },
  { id: 'hook', kind: 'webhook' as const, enabled: true, minSeverity: 'warning' as const, target },
];
const warning = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'warning', status: 'open', recurrences: 0, raisedAt: 1,
  message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const observation = (id: string): Record<string, unknown> => ({
  id, type: 'fall', severity: 'severe', phase: 'raised', t: 10, trackId: 1,
  pos: [2, 2], roomId: 'living', message: '真实观察到的跌倒', evidence: ['外部传感器观察'], modalities: ['rf'],
});
const publicLookup = async (): Promise<string[]> => ['93.184.216.34'];
const NOW = 1_767_000_000_000;

test('F7-02 runtime webhook key rotation updates headers, persists the file, audits metadata only and reloads', async () => {
  const dir = freshDir();
  const keyFile = join(dir, 'notify-webhook-keys.json');
  const journal = createJournal(dir);
  const captured: Array<{ headers: Record<string, string>; body: string }> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    captured.push({ headers: init?.headers as Record<string, string>, body: String(init?.body) });
    return new Response(null, { status: 204 });
  };
  const service = createNotifyService({
    journal, fetch: fakeFetch, lookup: publicLookup, webhookKeyFile: keyFile,
    webhookSecret: 'old-secret', webhookKeyId: 'k1', now: () => NOW,
  });
  assert.deepEqual(service.webhookKeyInfo(), { configured: true, keyId: 'k1' });
  const rotated = service.setWebhookSecret('new-secret', 'k2');
  assert.deepEqual(rotated, {
    configured: true, keyId: 'k2', rotatedAt: new Date(NOW).toISOString(),
    previousConfigured: true, previousKeyId: 'k1',
  });
  const stored = JSON.parse(readFileSync(keyFile, 'utf8')) as Record<string, unknown>;
  assert.equal(stored.version, 1);
  assert.equal(stored.secret, 'new-secret');
  assert.equal(stored.keyId, 'k2');
  assert.deepEqual(stored.previous, { secret: 'old-secret', keyId: 'k1' });
  assert.equal(readFileSync(join(dir, 'audit.jsonl'), 'utf8').includes('new-secret'), false, 'audit never stores the secret');
  const rotatedLine = journal.read('audit').find((line) => line.kind === 'notify.webhook_key_rotated');
  assert.equal(rotatedLine?.data.keyId, 'k2');
  assert.equal('secret' in (rotatedLine?.data ?? {}), false);

  service.updatePolicy({ channels: hookChannels('https://example.com/hook') });
  service.observe(warning('rotate-1'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  const first = captured[0];
  assert.ok(first !== undefined);
  assert.equal(first.headers['x-hearth-key-id'], 'k2');
  assert.equal(
    first.headers['x-hearth-signature'],
    signWebhookPayload('new-secret', first.headers['x-hearth-timestamp'] ?? '', first.headers['x-hearth-nonce'] ?? '', first.body),
  );

  const reloaded = createNotifyService({
    journal: createJournal(dir), fetch: fakeFetch, lookup: publicLookup, webhookKeyFile: keyFile,
    webhookSecret: 'old-secret', webhookKeyId: 'k1', now: () => NOW,
  });
  assert.deepEqual(reloaded.webhookKeyInfo(), rotated, 'the persisted file overrides startup options');
  reloaded.observe(warning('rotate-2'), { drill: false, at: '2026-12-17T09:00:01.000Z' });
  await reloaded.flush();
  const second = captured[1];
  assert.ok(second !== undefined);
  assert.equal(second.headers['x-hearth-key-id'], 'k2');
  assert.equal(
    second.headers['x-hearth-signature'],
    signWebhookPayload('new-secret', second.headers['x-hearth-timestamp'] ?? '', second.headers['x-hearth-nonce'] ?? '', second.body),
  );

  assert.throws(() => service.setWebhookSecret('   '), /Webhook 签名密钥不能为空/);
  assert.throws(() => service.setWebhookSecret('x', 'bad id'), /密钥标识格式不合法/);
  writeFileSync(keyFile, '{not json', 'utf8');
  assert.throws(() => createNotifyService({ journal, webhookKeyFile: keyFile }), /Webhook 密钥文件/);
});

test('F7-02 hub exposes owner-only webhook key rotation and signs deliveries with the rotated key', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const dir = freshDir();
  const accounts: AccountConfig[] = [
    { id: 'owner', role: 'owner', token: 'owner-token' },
    { id: 'guest', role: 'guest', token: 'guest-token' },
  ];
  const captured: Array<{ headers: Record<string, string>; body: string }> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    captured.push({ headers: init?.headers as Record<string, string>, body: String(init?.body) });
    return new Response(null, { status: 204 });
  };
  const hub = await createHub({
    scene, plan, dataDir: dir, port: 0, clock: false, accounts,
    notifications: {
      tickMs: 0, allowPrivateTargets: true, fetch: fakeFetch, webhookSecret: 'old-secret', webhookKeyId: 'k1',
    },
  });
  const auth = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });
  try {
    const info = await fetch(`${hub.url}/api/notifications/webhook-key`, { headers: auth('guest-token') });
    assert.equal(info.status, 200);
    const infoBody = await info.json() as Record<string, unknown>;
    assert.equal(infoBody.configured, true);
    assert.equal(infoBody.keyId, 'k1');
    assert.equal('secret' in infoBody, false);
    assert.equal((await fetch(`${hub.url}/api/notifications/webhook-key`)).status, 401);

    const guestRotate = await fetch(`${hub.url}/api/notifications/webhook-key/rotate`, {
      method: 'POST', headers: { ...auth('guest-token'), 'content-type': 'application/json' },
      body: JSON.stringify({ secret: 'new-secret', keyId: 'k2' }),
    });
    assert.equal(guestRotate.status, 403);
    for (const payload of [{}, { secret: '   ' }, { secret: 'ok-secret', keyId: 'bad id' }, { secret: 1 }]) {
      const bad = await fetch(`${hub.url}/api/notifications/webhook-key/rotate`, {
        method: 'POST', headers: { ...auth('owner-token'), 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(bad.status, 400, JSON.stringify(payload));
      assert.equal((await bad.json() as { error: string }).error, 'bad_webhook_key');
    }
    const rotated = await fetch(`${hub.url}/api/notifications/webhook-key/rotate`, {
      method: 'POST', headers: { ...auth('owner-token'), 'content-type': 'application/json' },
      body: JSON.stringify({ secret: 'new-secret', keyId: 'k2' }),
    });
    assert.equal(rotated.status, 200);
    const rotatedBody = NotifyWebhookKeyRotateResponseSchema.parse(await rotated.json());
    assert.equal(rotatedBody.keyId, 'k2');
    assert.equal(rotatedBody.configured, true);
    assert.equal(readFileSync(join(dir, 'audit.jsonl'), 'utf8').includes('new-secret'), false);

    const policy = await fetch(`${hub.url}/api/notifications/policy`, {
      method: 'POST', headers: { ...auth('owner-token'), 'content-type': 'application/json' },
      body: JSON.stringify({ channels: hookChannels('http://127.0.0.1:9/hook') }),
    });
    assert.equal(policy.status, 200);
    const ingested = await fetch(`${hub.url}/api/alerts/ingest`, {
      method: 'POST', headers: { ...auth('owner-token'), 'content-type': 'application/json' },
      body: JSON.stringify({ events: [observation('fall:rotate-api')] }),
    });
    assert.equal(ingested.status, 200);
    await hub.notify.flush();
    const request = captured[0];
    assert.ok(request !== undefined);
    assert.equal(request.headers['x-hearth-key-id'], 'k2');
    assert.equal(
      request.headers['x-hearth-signature'],
      signWebhookPayload('new-secret', request.headers['x-hearth-timestamp'] ?? '', request.headers['x-hearth-nonce'] ?? '', request.body),
    );
  } finally {
    await hub.close();
  }
});

test('F7-02 a rotated webhook key persists across hub restarts without the startup secret option', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const dir = freshDir();
  const accounts: AccountConfig[] = [{ id: 'owner', role: 'owner', token: 'owner-token' }];
  const auth = { authorization: 'Bearer owner-token', 'content-type': 'application/json' };
  const captured: Array<{ headers: Record<string, string>; body: string }> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    captured.push({ headers: init?.headers as Record<string, string>, body: String(init?.body) });
    return new Response(null, { status: 204 });
  };
  const first = await createHub({
    scene, plan, dataDir: dir, port: 0, clock: false, accounts,
    notifications: {
      tickMs: 0, allowPrivateTargets: true, fetch: fakeFetch, webhookSecret: 'old-secret', webhookKeyId: 'k1',
    },
  });
  try {
    const rotated = await fetch(`${first.url}/api/notifications/webhook-key/rotate`, {
      method: 'POST', headers: auth, body: JSON.stringify({ secret: 'persisted-secret', keyId: 'k-restart' }),
    });
    assert.equal(rotated.status, 200);
    const policy = await fetch(`${first.url}/api/notifications/policy`, {
      method: 'POST', headers: auth, body: JSON.stringify({ channels: hookChannels('http://127.0.0.1:9/hook') }),
    });
    assert.equal(policy.status, 200);
  } finally {
    await first.close();
  }
  const second = await createHub({
    scene, plan, dataDir: dir, port: 0, clock: false, accounts,
    notifications: { tickMs: 0, allowPrivateTargets: true, fetch: fakeFetch },
  });
  try {
    assert.deepEqual(second.notify.webhookKeyInfo(), {
      configured: true, keyId: 'k-restart', rotatedAt: second.notify.webhookKeyInfo().rotatedAt,
      previousConfigured: true, previousKeyId: 'k1',
    });
    const ingested = await fetch(`${second.url}/api/alerts/ingest`, {
      method: 'POST', headers: auth, body: JSON.stringify({ events: [observation('fall:rotate-restart')] }),
    });
    assert.equal(ingested.status, 200);
    await second.notify.flush();
    const request = captured[0];
    assert.ok(request !== undefined);
    assert.equal(request.headers['x-hearth-key-id'], 'k-restart');
    assert.equal(
      request.headers['x-hearth-signature'],
      signWebhookPayload('persisted-secret', request.headers['x-hearth-timestamp'] ?? '', request.headers['x-hearth-nonce'] ?? '', request.body),
    );
  } finally {
    await second.close();
  }
});
