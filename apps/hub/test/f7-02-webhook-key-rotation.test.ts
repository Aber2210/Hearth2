// F7-02 / NFR-S Webhook 密钥轮换与多密钥验证：可选 x-hearth-key-id 头、接收端密钥环按 id 选钥/遍历验签、格式校验与网关透传。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AlertRecord } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';
import { signWebhookPayload, verifyWebhookSignature } from '../src/webhookSign.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-keyrot-'));
const policyChannels = (target: string) => [
  { id: 'in-app', kind: 'in_app' as const, enabled: true, minSeverity: 'severe' as const },
  { id: 'hook', kind: 'webhook' as const, enabled: true, minSeverity: 'warning' as const, target },
];
const warning = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'warning', status: 'open', recurrences: 0, raisedAt: 1,
  message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const observation = (): Record<string, unknown> => ({
  id: 'fall:keyrot-1', type: 'fall', severity: 'severe', phase: 'raised', t: 10, trackId: 1,
  pos: [2, 2], roomId: 'living', message: '真实观察到的跌倒', evidence: ['外部传感器观察'], modalities: ['rf'],
});
const publicLookup = async (): Promise<string[]> => ['93.184.216.34'];

test('F7-02 signed webhook delivery carries an optional key id and a keyring verifies by id or by trying all keys', async () => {
  const fetched: Array<{ headers: Record<string, string>; body: string }> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    fetched.push({ headers: init?.headers as Record<string, string>, body: String(init?.body) });
    return new Response(null, { status: 204 });
  };
  const nowMs = 1_767_000_000_000;
  const nonce = '0123456789abcdef0123456789abcdef';
  const service = createNotifyService({
    journal: createJournal(freshDir()), fetch: fakeFetch, lookup: publicLookup,
    webhookSecret: 'new-secret', webhookKeyId: 'k-2026-12', now: () => nowMs, webhookNonce: () => nonce,
  });
  service.updatePolicy({ channels: policyChannels('https://example.com/hook') });
  service.observe(warning('keyrot-1'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  const request = fetched[0];
  assert.ok(request !== undefined);
  assert.equal(request.headers['x-hearth-key-id'], 'k-2026-12');
  assert.equal(request.headers['x-hearth-timestamp'], '1767000000');
  assert.equal(request.headers['x-hearth-nonce'], nonce);
  assert.equal(request.headers['x-hearth-signature'], signWebhookPayload('new-secret', '1767000000', nonce, request.body));
  const base = {
    body: request.body, timestamp: request.headers['x-hearth-timestamp'], nonce: request.headers['x-hearth-nonce'],
    signature: request.headers['x-hearth-signature'], keyId: request.headers['x-hearth-key-id'], now: nowMs,
  };
  const keyring = [
    { id: 'k-2025-06', secret: 'old-secret' },
    { id: 'k-2026-12', secret: 'new-secret' },
  ];
  const seen = new Set<string>();
  assert.deepEqual(verifyWebhookSignature({ ...base, secrets: keyring, seenNonces: seen }), { ok: true });
  assert.deepEqual(
    verifyWebhookSignature({ ...base, secrets: keyring, seenNonces: seen }),
    { ok: false, reason: 'replayed_nonce' },
  );
  assert.deepEqual(verifyWebhookSignature({ ...base, secrets: keyring, keyId: 'k-2025-06' }), { ok: false, reason: 'bad_signature' });
  assert.deepEqual(verifyWebhookSignature({ ...base, secrets: keyring, keyId: 'k-2099' }), { ok: false, reason: 'unknown_key' });
  assert.deepEqual(verifyWebhookSignature({ ...base, secrets: ['old-secret', 'new-secret'], keyId: undefined }), { ok: true });
  assert.deepEqual(verifyWebhookSignature({ ...base, secrets: ['old-secret'] }), { ok: false, reason: 'bad_signature' });
  assert.deepEqual(verifyWebhookSignature({ ...base, secrets: [] }), { ok: false, reason: 'unknown_key' });
  assert.deepEqual(verifyWebhookSignature({ ...base, secret: 'new-secret' }), { ok: true });
  assert.deepEqual(verifyWebhookSignature({ ...base, secret: 'new-secret', keyId: 'any-id' }), { ok: true });
  assert.deepEqual(verifyWebhookSignature({ ...base, secrets: keyring, body: '{"tampered":true}' }), { ok: false, reason: 'bad_signature' });
  assert.deepEqual(verifyWebhookSignature({ ...base, secrets: keyring, keyId: 'bad id' }), { ok: false, reason: 'bad_key_id' });
});

test('F7-02 key id is trimmed, omitted when blank, and malformed key ids are rejected', async () => {
  const captured: Array<Record<string, string>> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    captured.push(init?.headers as Record<string, string>);
    return new Response(null, { status: 204 });
  };
  const base = { journal: createJournal(freshDir()), fetch: fakeFetch, lookup: publicLookup, webhookSecret: 's3cret' };
  for (const [keyId, expected] of [['  k-trimmed  ', 'k-trimmed'], ['   ', undefined]] as const) {
    const service = createNotifyService({ ...base, ...(keyId === undefined ? {} : { webhookKeyId: keyId }) });
    service.updatePolicy({ channels: policyChannels('https://example.com/hook') });
    const before = captured.length;
    service.observe(warning(`keyrot-trim-${before}`), { drill: false, at: '2026-12-17T09:00:00.000Z' });
    await service.flush();
    assert.equal(captured.length, before + 1);
    assert.equal(captured[before]?.['x-hearth-key-id'], expected);
  }
  for (const bad of ['bad id', 'bad/id', 'x'.repeat(65)]) {
    assert.throws(
      () => createNotifyService({ journal: createJournal(freshDir()), webhookSecret: 's3cret', webhookKeyId: bad }),
      /密钥标识格式不合法/,
      bad,
    );
  }
  const unsigned = createNotifyService({ journal: createJournal(freshDir()), webhookKeyId: 'k-no-secret', fetch: fakeFetch });
  unsigned.updatePolicy({ channels: policyChannels('https://example.com/hook') });
  const before = captured.length;
  unsigned.observe(warning('keyrot-unsigned'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await unsigned.flush();
  assert.equal(captured[before]?.['x-hearth-key-id'], undefined, 'key id header requires a signing secret');
});

test('F7-02 hub passes the webhook key id through options and signatures verify against a rotated keyring', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const accounts: AccountConfig[] = [{ id: 'owner', role: 'owner', token: 'owner-token' }];
  const fetched: Array<{ headers: Record<string, string>; body: string }> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    fetched.push({ headers: init?.headers as Record<string, string>, body: String(init?.body) });
    return new Response(null, { status: 204 });
  };
  const hub = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts,
    notifications: {
      tickMs: 0, allowPrivateTargets: true, fetch: fakeFetch, webhookSecret: 'hub-secret', webhookKeyId: 'hub-2026-12',
    },
  });
  try {
    const policy = await fetch(`${hub.url}/api/notifications/policy`, {
      method: 'POST',
      headers: { authorization: 'Bearer owner-token', 'content-type': 'application/json' },
      body: JSON.stringify({ channels: policyChannels('http://127.0.0.1:9/hook') }),
    });
    assert.equal(policy.status, 200);
    const ingested = await fetch(`${hub.url}/api/alerts/ingest`, {
      method: 'POST',
      headers: { authorization: 'Bearer owner-token', 'content-type': 'application/json' },
      body: JSON.stringify({ events: [observation()] }),
    });
    assert.equal(ingested.status, 200);
    await hub.notify.flush();
    assert.equal(fetched.length, 1);
    const request = fetched[0];
    assert.ok(request !== undefined);
    assert.equal(request.headers['x-hearth-key-id'], 'hub-2026-12');
    assert.deepEqual(
      verifyWebhookSignature({
        secrets: [{ id: 'hub-2025-01', secret: 'hub-old-secret' }, { id: 'hub-2026-12', secret: 'hub-secret' }],
        keyId: request.headers['x-hearth-key-id'],
        timestamp: request.headers['x-hearth-timestamp'],
        nonce: request.headers['x-hearth-nonce'],
        signature: request.headers['x-hearth-signature'],
        body: request.body,
      }),
      { ok: true },
    );
  } finally {
    await hub.close();
  }
});
