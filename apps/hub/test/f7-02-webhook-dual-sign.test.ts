// F7-02 / NFR-S Webhook 双签过渡期（WU-074）：轮换保留上一密钥并对发送双签、持久化/重载/二次轮换换代、接收端兼容验签与防重放、网关 API 元数据。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  NotifyWebhookKeyInfoSchema, NotifyWebhookKeyRotateResponseSchema, type AlertRecord,
} from '@hearth/protocol';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';
import {
  signWebhookPayload, verifyWebhookSignature, WEBHOOK_KEY_ID_HEADER, WEBHOOK_NONCE_HEADER,
  WEBHOOK_PREV_KEY_ID_HEADER, WEBHOOK_PREV_SIGNATURE_HEADER, WEBHOOK_SIGNATURE_HEADER, WEBHOOK_TIMESTAMP_HEADER,
} from '../src/webhookSign.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-dualsign-'));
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

test('F7-02 rotation dual-signs with the previous key, persists one prior generation and replaces it on the next rotation', async () => {
  const dir = freshDir();
  const keyFile = join(dir, 'notify-webhook-keys.json');
  const journal = createJournal(dir);
  const captured: Array<{ headers: Record<string, string>; body: string }> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    captured.push({ headers: init?.headers as Record<string, string>, body: String(init?.body) });
    return new Response(null, { status: 204 });
  };
  let clock = NOW;
  const service = createNotifyService({
    journal, fetch: fakeFetch, lookup: publicLookup, webhookKeyFile: keyFile,
    webhookSecret: 'old-secret', webhookKeyId: 'k1', now: () => clock, webhookNonce: () => 'a'.repeat(32),
  });
  assert.deepEqual(service.webhookKeyInfo(), { configured: true, keyId: 'k1' });
  service.updatePolicy({ channels: hookChannels('https://example.com/hook') });
  service.observe(warning('dual-before'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  assert.equal(captured[0]?.headers[WEBHOOK_KEY_ID_HEADER], 'k1');
  assert.equal(captured[0]?.headers[WEBHOOK_PREV_SIGNATURE_HEADER], undefined);
  assert.equal(captured[0]?.headers[WEBHOOK_PREV_KEY_ID_HEADER], undefined);

  clock += 1000;
  const rotated = service.setWebhookSecret('new-secret', 'k2');
  assert.deepEqual(rotated, {
    configured: true, keyId: 'k2', rotatedAt: new Date(clock).toISOString(),
    previousConfigured: true, previousKeyId: 'k1',
  });
  const stored = JSON.parse(readFileSync(keyFile, 'utf8')) as { secret: string; keyId?: string; previous?: Record<string, unknown> };
  assert.equal(stored.secret, 'new-secret');
  assert.deepEqual(stored.previous, { secret: 'old-secret', keyId: 'k1' });
  assert.equal(readFileSync(keyFile, 'utf8').includes('new-secret'), true);
  service.observe(warning('dual-after'), { drill: false, at: '2026-12-17T09:00:01.000Z' });
  await service.flush();
  const dual = captured[1];
  assert.ok(dual !== undefined);
  const timestamp = dual.headers[WEBHOOK_TIMESTAMP_HEADER] ?? '';
  const nonce = dual.headers[WEBHOOK_NONCE_HEADER] ?? '';
  assert.equal(dual.headers[WEBHOOK_KEY_ID_HEADER], 'k2');
  assert.equal(dual.headers[WEBHOOK_SIGNATURE_HEADER], signWebhookPayload('new-secret', timestamp, nonce, dual.body));
  assert.equal(dual.headers[WEBHOOK_PREV_KEY_ID_HEADER], 'k1');
  assert.equal(dual.headers[WEBHOOK_PREV_SIGNATURE_HEADER], signWebhookPayload('old-secret', timestamp, nonce, dual.body));
  const dualVerification = {
    keyId: dual.headers[WEBHOOK_KEY_ID_HEADER], signature: dual.headers[WEBHOOK_SIGNATURE_HEADER],
    previousSignature: dual.headers[WEBHOOK_PREV_SIGNATURE_HEADER], previousKeyId: dual.headers[WEBHOOK_PREV_KEY_ID_HEADER],
    body: dual.body, timestamp, nonce, now: clock,
  };
  assert.deepEqual(verifyWebhookSignature({
    ...dualVerification,
    secrets: [{ id: 'k1', secret: 'old-secret' }, { id: 'k2', secret: 'new-secret' }],
  }), { ok: true });
  assert.deepEqual(verifyWebhookSignature({
    ...dualVerification, secrets: [{ id: 'k1', secret: 'old-secret' }],
  }), { ok: true }, 'a receiver still trusting only the old key accepts the dual-signed request');

  const reloaded = createNotifyService({
    journal: createJournal(dir), fetch: fakeFetch, lookup: publicLookup, webhookKeyFile: keyFile,
    webhookSecret: 'ignored', now: () => clock, webhookNonce: () => 'b'.repeat(32),
  });
  assert.deepEqual(reloaded.webhookKeyInfo(), rotated, 'the previous key survives a restart');
  reloaded.observe(warning('dual-reload'), { drill: false, at: '2026-12-17T09:00:02.000Z' });
  await reloaded.flush();
  const afterReload = captured[2];
  assert.ok(afterReload !== undefined);
  assert.equal(afterReload.headers[WEBHOOK_PREV_KEY_ID_HEADER], 'k1');
  assert.equal(afterReload.headers[WEBHOOK_PREV_SIGNATURE_HEADER], signWebhookPayload(
    'old-secret', afterReload.headers[WEBHOOK_TIMESTAMP_HEADER] ?? '', afterReload.headers[WEBHOOK_NONCE_HEADER] ?? '', afterReload.body,
  ));

  clock += 1000;
  const secondRotation = reloaded.setWebhookSecret('third-secret', 'k3');
  assert.equal(secondRotation.keyId, 'k3');
  assert.equal(secondRotation.previousConfigured, true);
  assert.equal(secondRotation.previousKeyId, 'k2');
  const storedAgain = JSON.parse(readFileSync(keyFile, 'utf8')) as { previous?: Record<string, unknown> };
  assert.deepEqual(storedAgain.previous, { secret: 'new-secret', keyId: 'k2' });
  assert.equal(readFileSync(keyFile, 'utf8').includes('old-secret'), false, 'only one previous generation is kept');
  reloaded.observe(warning('dual-third'), { drill: false, at: '2026-12-17T09:00:03.000Z' });
  await reloaded.flush();
  const third = captured[3];
  assert.ok(third !== undefined);
  assert.equal(third.headers[WEBHOOK_PREV_KEY_ID_HEADER], 'k2');
  assert.equal(third.headers[WEBHOOK_PREV_SIGNATURE_HEADER], signWebhookPayload(
    'new-secret', third.headers[WEBHOOK_TIMESTAMP_HEADER] ?? '', third.headers[WEBHOOK_NONCE_HEADER] ?? '', third.body,
  ));

  const firstDir = freshDir();
  const first = createNotifyService({ journal: createJournal(firstDir), webhookKeyFile: join(firstDir, 'key.json'), now: () => NOW });
  const firstInfo = first.setWebhookSecret('first-secret', 'kx');
  assert.deepEqual(firstInfo, { configured: true, keyId: 'kx', rotatedAt: new Date(NOW).toISOString() });
  assert.equal('previous' in (JSON.parse(readFileSync(join(firstDir, 'key.json'), 'utf8')) as Record<string, unknown>), false);
});

test('F7-02 verifyWebhookSignature accepts either signature of a dual-signed request and keeps replay protection', () => {
  const body = '{"deliveryId":"x"}';
  const timestamp = String(Math.floor(NOW / 1000));
  const nonce = 'c'.repeat(32);
  const sigNew = signWebhookPayload('new-secret', timestamp, nonce, body);
  const sigOld = signWebhookPayload('old-secret', timestamp, nonce, body);
  const wrong = signWebhookPayload('wrong-secret', timestamp, nonce, body);
  const keyring = [{ id: 'k1', secret: 'old-secret' }, { id: 'k2', secret: 'new-secret' }];
  const base = { body, timestamp, nonce, now: NOW };
  assert.deepEqual(verifyWebhookSignature({
    ...base, secrets: keyring, keyId: 'k2', signature: sigNew, previousSignature: sigOld, previousKeyId: 'k1',
  }), { ok: true });
  assert.deepEqual(verifyWebhookSignature({
    ...base, secrets: keyring, keyId: 'k2', signature: wrong, previousSignature: sigOld, previousKeyId: 'k1',
  }), { ok: true }, 'a mismatching primary signature is rescued by the previous signature');
  assert.deepEqual(verifyWebhookSignature({
    ...base, secrets: [{ id: 'k1', secret: 'old-secret' }], keyId: 'k2', signature: sigNew,
    previousSignature: sigOld, previousKeyId: 'k1',
  }), { ok: true }, 'a receiver holding only the old key accepts via the previous signature');
  assert.deepEqual(verifyWebhookSignature({
    ...base, body: '{"deliveryId":"tampered"}', secrets: keyring, keyId: 'k2', signature: sigNew,
    previousSignature: sigOld, previousKeyId: 'k1',
  }), { ok: false, reason: 'bad_signature' });
  assert.deepEqual(verifyWebhookSignature({
    ...base, secrets: [{ id: 'k2', secret: 'new-secret' }], keyId: 'k2', signature: wrong,
    previousSignature: sigOld, previousKeyId: 'k1',
  }), { ok: false, reason: 'bad_signature' });
  assert.deepEqual(verifyWebhookSignature({
    ...base, secrets: [{ id: 'k9', secret: 'other' }], keyId: 'k2', signature: sigNew,
    previousSignature: sigOld, previousKeyId: 'k1',
  }), { ok: false, reason: 'unknown_key' });
  assert.deepEqual(verifyWebhookSignature({
    ...base, secrets: keyring, keyId: 'k2', signature: sigNew, previousSignature: 'garbage', previousKeyId: 'k1',
  }), { ok: true }, 'a malformed previous signature is ignored when the primary matches');
  assert.deepEqual(verifyWebhookSignature({
    ...base, secrets: keyring, keyId: 'k2', signature: wrong, previousSignature: sigOld, previousKeyId: 'bad id',
  }), { ok: false, reason: 'bad_signature' }, 'an invalid previousKeyId is never used to select keys');
  const seen = new Set<string>();
  assert.deepEqual(verifyWebhookSignature({
    ...base, secrets: keyring, keyId: 'k2', signature: wrong, previousSignature: sigOld, previousKeyId: 'k1', seenNonces: seen,
  }), { ok: true });
  assert.deepEqual(verifyWebhookSignature({
    ...base, secrets: keyring, keyId: 'k2', signature: sigNew, previousSignature: sigOld, previousKeyId: 'k1', seenNonces: seen,
  }), { ok: false, reason: 'replayed_nonce' }, 'the nonce is consumed once whichever signature matched');
});

test('F7-02 hub rotation API exposes the dual-sign previous key and delivers dual-signed webhooks', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const dir = freshDir();
  const captured: Array<{ headers: Record<string, string>; body: string }> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    captured.push({ headers: init?.headers as Record<string, string>, body: String(init?.body) });
    return new Response(null, { status: 204 });
  };
  const hub = await createHub({
    scene, plan, dataDir: dir, port: 0, clock: false, token: 'owner-token',
    notifications: {
      tickMs: 0, allowPrivateTargets: true, fetch: fakeFetch, webhookSecret: 'old-secret', webhookKeyId: 'k1',
    },
  });
  const auth = { authorization: 'Bearer owner-token' };
  const jsonAuth = { ...auth, 'content-type': 'application/json' };
  try {
    const before = await fetch(`${hub.url}/api/notifications/webhook-key`, { headers: auth });
    assert.equal((await before.json() as Record<string, unknown>).previousConfigured, undefined);
    const rotated = await fetch(`${hub.url}/api/notifications/webhook-key/rotate`, {
      method: 'POST', headers: jsonAuth, body: JSON.stringify({ secret: 'new-gw-secret', keyId: 'k2' }),
    });
    assert.equal(rotated.status, 200);
    const rotatedText = await rotated.text();
    assert.equal(rotatedText.includes('new-gw-secret'), false);
    const parsed = NotifyWebhookKeyRotateResponseSchema.parse(JSON.parse(rotatedText));
    assert.equal(parsed.keyId, 'k2');
    assert.equal(parsed.previousConfigured, true);
    assert.equal(parsed.previousKeyId, 'k1');
    const after = await fetch(`${hub.url}/api/notifications/webhook-key`, { headers: auth });
    const afterBody = NotifyWebhookKeyInfoSchema.parse(await after.json());
    assert.equal(afterBody.previousConfigured, true);
    assert.equal(afterBody.previousKeyId, 'k1');

    const policy = await fetch(`${hub.url}/api/notifications/policy`, {
      method: 'POST', headers: jsonAuth,
      body: JSON.stringify({ channels: hookChannels('http://127.0.0.1:9/hook'), webhookAllowedHosts: ['127.0.0.1'] }),
    });
    assert.equal(policy.status, 200);
    const ingested = await fetch(`${hub.url}/api/alerts/ingest`, {
      method: 'POST', headers: jsonAuth, body: JSON.stringify({ events: [observation('fall:dual-api')] }),
    });
    assert.equal(ingested.status, 200);
    await hub.notify.flush();
    const request = captured[0];
    assert.ok(request !== undefined);
    const timestamp = request.headers[WEBHOOK_TIMESTAMP_HEADER] ?? '';
    const nonce = request.headers[WEBHOOK_NONCE_HEADER] ?? '';
    assert.equal(request.headers[WEBHOOK_KEY_ID_HEADER], 'k2');
    assert.equal(request.headers[WEBHOOK_SIGNATURE_HEADER], signWebhookPayload('new-gw-secret', timestamp, nonce, request.body));
    assert.equal(request.headers[WEBHOOK_PREV_KEY_ID_HEADER], 'k1');
    assert.equal(request.headers[WEBHOOK_PREV_SIGNATURE_HEADER], signWebhookPayload('old-secret', timestamp, nonce, request.body));
  } finally {
    await hub.close();
  }
});
