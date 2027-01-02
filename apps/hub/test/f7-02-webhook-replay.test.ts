// F7-02 / NFR-S Webhook 签名时间戳/nonce 防重放与强制签名：签名头覆盖、接收端验签/重放拒绝、策略与投递拦截、网关 API。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NotifyPolicySchema, type AlertRecord } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';
import { signWebhookPayload, verifyWebhookSignature } from '../src/webhookSign.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-replay-'));
const policyChannels = (target: string) => [
  { id: 'in-app', kind: 'in_app' as const, enabled: true, minSeverity: 'severe' as const },
  { id: 'hook', kind: 'webhook' as const, enabled: true, minSeverity: 'warning' as const, target },
];
const warning = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'warning', status: 'open', recurrences: 0, raisedAt: 1,
  message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const publicLookup = async (): Promise<string[]> => ['93.184.216.34'];

test('F7-02 signed webhook deliveries carry a timestamp, a unique nonce and a verifiable signature', async () => {
  const fetched: Array<{ headers: Record<string, string>; body: string }> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    fetched.push({ headers: init?.headers as Record<string, string>, body: String(init?.body) });
    return new Response(null, { status: 204 });
  };
  const nowMs = 1_767_000_000_000;
  const service = createNotifyService({
    journal: createJournal(freshDir()), fetch: fakeFetch, lookup: publicLookup,
    webhookSecret: 's3cret', now: () => nowMs,
  });
  service.updatePolicy({ channels: policyChannels('https://example.com/hook') });
  service.observe(warning('replay-a'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  service.observe(warning('replay-b'), { drill: false, at: '2026-12-17T09:00:01.000Z' });
  await service.flush();
  assert.equal(fetched.length, 2);
  const seen = new Set<string>();
  const nonces = new Set<string>();
  for (const item of fetched) {
    const timestamp = item.headers['x-hearth-timestamp'];
    const nonce = item.headers['x-hearth-nonce'];
    const signature = item.headers['x-hearth-signature'];
    assert.equal(timestamp, '1767000000');
    assert.match(nonce ?? '', /^[0-9a-f]{32}$/);
    nonces.add(nonce ?? '');
    assert.equal(signature, signWebhookPayload('s3cret', timestamp ?? '', nonce ?? '', item.body));
    assert.deepEqual(
      verifyWebhookSignature({ secret: 's3cret', body: item.body, timestamp, nonce, signature, now: nowMs, seenNonces: seen }),
      { ok: true },
    );
  }
  assert.equal(nonces.size, 2, 'each delivery gets a fresh nonce');
  const first = fetched[0];
  assert.ok(first !== undefined);
  assert.deepEqual(
    verifyWebhookSignature({
      secret: 's3cret', body: first.body, timestamp: first.headers['x-hearth-timestamp'],
      nonce: first.headers['x-hearth-nonce'], signature: first.headers['x-hearth-signature'], now: nowMs, seenNonces: seen,
    }),
    { ok: false, reason: 'replayed_nonce' },
  );
});

test('F7-02 webhook verification rejects tampered, stale, malformed and wrongly signed requests', () => {
  const timestamp = '1767000000';
  const nonce = '00112233445566778899aabbccddeeff';
  const body = '{"hello":"world"}';
  const signature = signWebhookPayload('s3cret', timestamp, nonce, body);
  const now = 1_767_000_000_000;
  const verify = (overrides: Partial<Parameters<typeof verifyWebhookSignature>[0]> = {}) =>
    verifyWebhookSignature({ secret: 's3cret', body, timestamp, nonce, signature, now, ...overrides });
  assert.deepEqual(verify(), { ok: true });
  assert.deepEqual(verify({ secret: 'other' }), { ok: false, reason: 'bad_signature' });
  assert.deepEqual(verify({ body: '{"hello":"tampered"}' }), { ok: false, reason: 'bad_signature' });
  assert.deepEqual(verify({ nonce: 'ffeeddccbbaa99887766554433221100' }), { ok: false, reason: 'bad_signature' });
  assert.deepEqual(verify({ timestamp: '1767000001' }), { ok: false, reason: 'bad_signature' });
  assert.deepEqual(verify({ now: now + 300_001 }), { ok: false, reason: 'stale_timestamp' });
  assert.deepEqual(verify({ now: now - 300_001 }), { ok: false, reason: 'stale_timestamp' });
  assert.deepEqual(verify({ now: now + 300_000, toleranceMs: 300_000 }), { ok: true });
  assert.deepEqual(verify({ timestamp: undefined }), { ok: false, reason: 'missing_headers' });
  assert.deepEqual(verify({ nonce: undefined }), { ok: false, reason: 'missing_headers' });
  assert.deepEqual(verify({ timestamp: 'abc' }), { ok: false, reason: 'bad_timestamp' });
  assert.deepEqual(verify({ nonce: 'xyz' }), { ok: false, reason: 'bad_nonce' });
  assert.deepEqual(verify({ signature: 'sha256=short' }), { ok: false, reason: 'bad_signature' });

  const seen = new Set<string>();
  const poisonNonce = '00212233445566778899aabbccddeeff';
  assert.deepEqual(verify({ nonce: poisonNonce, seenNonces: seen }), { ok: false, reason: 'bad_signature' });
  assert.equal(seen.has(poisonNonce), false, 'a failed signature must not consume the nonce');
  assert.deepEqual(verify({ seenNonces: seen }), { ok: true });
  assert.deepEqual(verify({ seenNonces: seen }), { ok: false, reason: 'replayed_nonce' });
});

test('F7-02 requireWebhookSignature blocks unsigned webhook policies and deliveries unless a secret is configured', async () => {
  const journal = createJournal(freshDir());
  const unsigned = createNotifyService({
    journal, requireWebhookSignature: true, fetch: async () => new Response(null, { status: 204 }), lookup: publicLookup,
  });
  assert.throws(
    () => unsigned.updatePolicy({ channels: policyChannels('https://example.com/hook') }),
    /强制要求 Webhook 签名/,
  );
  assert.equal(unsigned.updatePolicy({ quietHours: { enabled: true } }).quietHours.enabled, true);

  const signed = createNotifyService({
    journal: createJournal(freshDir()), requireWebhookSignature: true, webhookSecret: 's3cret',
    fetch: async () => new Response(null, { status: 204 }), lookup: publicLookup,
  });
  assert.equal(signed.updatePolicy({ channels: policyChannels('https://example.com/hook') }).channels.length, 2);

  const seeded = createJournal(freshDir());
  seeded.audit('notify.policy_updated', {
    policy: NotifyPolicySchema.parse({ channels: policyChannels('https://example.com/hook') }),
  });
  let calls = 0;
  const fetchSpy: typeof fetch = async () => {
    calls += 1;
    return new Response(null, { status: 204 });
  };
  const blocked = createNotifyService({
    journal: seeded, requireWebhookSignature: true, fetch: fetchSpy, lookup: publicLookup,
  });
  blocked.observe(warning('blocked-1'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await blocked.flush();
  assert.equal(calls, 0, 'a persisted webhook policy never reaches fetch without a secret');
  assert.match(
    blocked.deliveries().find((item) => item.alertId === 'blocked-1')?.detail ?? '',
    /强制要求 Webhook 签名，但未配置签名密钥/,
  );

  const scene = demoScene();
  const plan = demoPlan(scene);
  const accounts: AccountConfig[] = [{ id: 'owner', role: 'owner', token: 'owner-token' }];
  const hub = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts,
    notifications: { tickMs: 0, requireWebhookSignature: true },
  });
  try {
    const response = await fetch(`${hub.url}/api/notifications/policy`, {
      method: 'POST',
      headers: { authorization: 'Bearer owner-token', 'content-type': 'application/json' },
      body: JSON.stringify({ channels: policyChannels('https://example.com/hook') }),
    });
    assert.equal(response.status, 400);
    const body = await response.json() as { error: string; message: string };
    assert.equal(body.error, 'bad_notify_policy');
    assert.match(body.message, /强制要求 Webhook 签名/);
  } finally {
    await hub.close();
  }
});
