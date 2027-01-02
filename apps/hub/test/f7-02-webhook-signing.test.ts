// F7-02 / NFR-S Webhook HMAC-SHA256 签名与目标域名白名单：签名头、无密钥不签名、白名单策略/投递复查、网关配置透传。
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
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
import { hostAllowedByList, normalizeWebhookHost } from '../src/webhookGuard.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-sign-'));
const policyChannels = (target: string) => [
  { id: 'in-app', kind: 'in_app' as const, enabled: true, minSeverity: 'severe' as const },
  { id: 'hook', kind: 'webhook' as const, enabled: true, minSeverity: 'warning' as const, target },
];
const warning = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'warning', status: 'open', recurrences: 0, raisedAt: 1,
  message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const sign = (secret: string, timestamp: string, nonce: string, body: string): string =>
  `sha256=${createHmac('sha256', secret).update(`${timestamp}.${nonce}.${body}`).digest('hex')}`;
const observation = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'fall:sign-1', type: 'fall', severity: 'severe', phase: 'raised', t: 10, trackId: 1,
  pos: [2, 2], roomId: 'living', message: '真实观察到的跌倒', evidence: ['外部传感器观察'], modalities: ['rf'],
  ...overrides,
});

test('F7-02 webhook posts carry timestamp/nonce/HMAC-SHA256 headers only when a secret is configured', async () => {
  const fetched: Array<{ url: string; init: RequestInit | undefined }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    fetched.push({ url: String(input), init });
    return new Response(null, { status: 204 });
  };
  const lookup = async () => ['93.184.216.34'];
  const fixedNonce = '0123456789abcdef0123456789abcdef';
  const service = createNotifyService({
    journal: createJournal(freshDir()), fetch: fakeFetch, lookup, webhookSecret: 's3cret',
    now: () => 1_767_000_000_000, webhookNonce: () => fixedNonce,
  });
  service.updatePolicy({ channels: policyChannels('https://example.com/hook') });
  service.observe(warning('sign-1'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  assert.equal(fetched.length, 1);
  const init = fetched[0]?.init;
  const headers = init?.headers as Record<string, string>;
  assert.equal(headers['content-type'], 'application/json');
  assert.equal(headers['x-hearth-timestamp'], '1767000000');
  assert.equal(headers['x-hearth-nonce'], fixedNonce);
  assert.equal(headers['x-hearth-key-id'], undefined, 'no key id header unless configured');
  assert.equal(
    headers['x-hearth-signature'], sign('s3cret', '1767000000', fixedNonce, String(init?.body)),
    'signature covers timestamp, nonce and the exact raw body',
  );
  assert.equal((JSON.parse(String(init?.body)) as { alert: { id: string } }).alert.id, 'sign-1');
  assert.equal(service.deliveries().find((item) => item.alertId === 'sign-1')?.outcome, 'delivered');

  const plain: Array<{ init: RequestInit | undefined }> = [];
  const plainFetch: typeof fetch = async (_input, init) => {
    plain.push({ init });
    return new Response(null, { status: 204 });
  };
  const unsigned = createNotifyService({ journal: createJournal(freshDir()), fetch: plainFetch, lookup });
  unsigned.updatePolicy({ channels: policyChannels('https://example.com/hook') });
  unsigned.observe(warning('sign-2'), { drill: false, at: '2026-12-17T09:01:00.000Z' });
  await unsigned.flush();
  assert.equal(plain.length, 1);
  const plainHeaders = plain[0]?.init?.headers as Record<string, string>;
  assert.equal(plainHeaders['x-hearth-signature'], undefined, 'no secret means no signature header');
  assert.equal(plainHeaders['x-hearth-timestamp'], undefined);
  assert.equal(plainHeaders['x-hearth-nonce'], undefined);
  assert.equal(plainHeaders['x-hearth-key-id'], undefined);
});

test('F7-02 webhook host allowlist gates policy updates and is re-checked at delivery for persisted policies', async () => {
  const allowed = ['hooks.example.com', '*.notify.example.com'];
  assert.equal(normalizeWebhookHost('HOOKS.Example.com.'), 'hooks.example.com');
  assert.equal(hostAllowedByList('hooks.example.com', []), true, 'an empty allowlist allows every host');
  assert.equal(hostAllowedByList('HOOKS.example.com.', allowed), true);
  assert.equal(hostAllowedByList('sub.notify.example.com', allowed), true);
  assert.equal(hostAllowedByList('deep.sub.notify.example.com', allowed), true);
  assert.equal(hostAllowedByList('notify.example.com', allowed), true, 'wildcard covers the base domain too');
  assert.equal(hostAllowedByList('evilhooks.example.com', allowed), false, 'exact entries do not match other hosts');
  assert.equal(hostAllowedByList('sub.hooks.example.com', allowed), false);
  assert.equal(hostAllowedByList('notify.example.com.evil.com', allowed), false);
  assert.equal(hostAllowedByList('evil.com', allowed), false);

  const service = createNotifyService({ journal: createJournal(freshDir()), webhookAllowedHosts: allowed });
  for (const target of ['https://hooks.example.com/a', 'https://sub.notify.example.com/b', 'https://notify.example.com/c']) {
    const saved = service.updatePolicy({ channels: policyChannels(target) });
    assert.equal(saved.channels.find((channel) => channel.id === 'hook')?.target, target);
  }
  for (const target of [
    'https://evil.com/hook', 'https://evilhooks.example.com/hook', 'https://sub.hooks.example.com/hook',
    'https://notify.example.com.evil.com/hook', 'https://hooks.example.com.evil.com/hook',
  ]) {
    assert.throws(() => service.updatePolicy({ channels: policyChannels(target) }), /域名列表/, target);
  }

  const fetched: string[] = [];
  const fakeFetch: typeof fetch = async (input) => {
    fetched.push(String(input));
    return new Response(null, { status: 204 });
  };
  const seeded = createJournal(freshDir());
  seeded.audit('notify.policy_updated', {
    policy: NotifyPolicySchema.parse({ channels: policyChannels('https://blocked.example.com/hook') }),
  });
  const strict = createNotifyService({
    journal: seeded, webhookAllowedHosts: ['hooks.example.com'], fetch: fakeFetch, lookup: async () => ['93.184.216.34'],
  });
  strict.observe(warning('allow-1'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await strict.flush();
  assert.equal(fetched.length, 0, 'a persisted policy outside the allowlist never reaches the transport');
  assert.equal(strict.deliveries().find((item) => item.alertId === 'allow-1')?.detail, 'webhook 目标不在允许的域名列表中');
});

test('F7-02 hub passes the webhook signing secret and host allowlist from options', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const accounts: AccountConfig[] = [{ id: 'owner', role: 'owner', token: 'owner-token' }];
  const postPolicy = (url: string, target: string): Promise<Response> => fetch(`${url}/api/notifications/policy`, {
    method: 'POST',
    headers: { authorization: 'Bearer owner-token', 'content-type': 'application/json' },
    body: JSON.stringify({ channels: policyChannels(target) }),
  });

  const allowlisted = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts,
    notifications: { tickMs: 0, webhookAllowedHosts: ['hooks.example.com'] },
  });
  try {
    const bad = await postPolicy(allowlisted.url, 'https://evil.example.com/hook');
    assert.equal(bad.status, 400);
    const badBody = await bad.json() as { error: string; message: string };
    assert.equal(badBody.error, 'bad_notify_policy');
    assert.match(badBody.message, /域名列表/);
    assert.equal((await postPolicy(allowlisted.url, 'https://hooks.example.com/hook')).status, 200);
  } finally {
    await allowlisted.close();
  }

  const fetched: Array<{ url: string; init: RequestInit | undefined }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    fetched.push({ url: String(input), init });
    return new Response(null, { status: 204 });
  };
  const signed = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts,
    notifications: { tickMs: 0, allowPrivateTargets: true, webhookSecret: 'hub-secret', fetch: fakeFetch },
  });
  try {
    assert.equal((await postPolicy(signed.url, 'http://127.0.0.1:9/hook')).status, 200);
    const ingested = await fetch(`${signed.url}/api/alerts/ingest`, {
      method: 'POST',
      headers: { authorization: 'Bearer owner-token', 'content-type': 'application/json' },
      body: JSON.stringify({ events: [observation()] }),
    });
    assert.equal(ingested.status, 200);
    await signed.notify.flush();
    assert.equal(fetched.length, 1);
    assert.equal(fetched[0]?.url, 'http://127.0.0.1:9/hook');
    const body = String(fetched[0]?.init?.body);
    const signedHeaders = fetched[0]?.init?.headers as Record<string, string>;
    assert.equal(
      signedHeaders['x-hearth-signature'],
      sign('hub-secret', signedHeaders['x-hearth-timestamp'] ?? '', signedHeaders['x-hearth-nonce'] ?? '', body),
    );
    assert.deepEqual(
      signed.notify.deliveries().filter((item) => item.alertId === 'fall:sign-1').map((item) => [item.channelId, item.outcome]),
      [['in-app', 'delivered'], ['hook', 'delivered']],
    );
  } finally {
    await signed.close();
  }
});
