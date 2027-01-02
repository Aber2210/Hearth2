// F7-02 / NFR-S Webhook 目标 SSRF 防护：策略更新拒绝本机/内网/保留/认证 URL，投递前 DNS 复查并禁止重定向，显式开关可放开。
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
import { isBlockedAddress, webhookTargetProblem } from '../src/webhookGuard.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-ssrf-'));
const policyChannels = (target: string) => [
  { id: 'in-app', kind: 'in_app' as const, enabled: true, minSeverity: 'severe' as const },
  { id: 'hook', kind: 'webhook' as const, enabled: true, minSeverity: 'warning' as const, target },
];
const warning = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'warning', status: 'open', recurrences: 0, raisedAt: 1,
  message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});

test('F7-02 webhook policy rejects loopback, private, reserved and credential targets unless private targets are allowed', () => {
  const service = createNotifyService({ journal: createJournal(freshDir()) });
  const blocked: Array<[string, RegExp]> = [
    ['http://127.0.0.1:8080/hook', /本机|内网|保留/],
    ['http://localhost:3000/hook', /本机|内网/],
    ['http://sub.localhost/hook', /本机|内网/],
    ['http://printer.local/hook', /本机|内网/],
    ['http://intranet/hook', /公网域名|单标签/],
    ['http://10.0.0.8/hook', /本机|内网|保留/],
    ['http://172.16.5.4/hook', /本机|内网|保留/],
    ['http://192.168.1.20/hook', /本机|内网|保留/],
    ['http://169.254.169.254/latest/meta-data', /本机|内网|保留/],
    ['http://100.64.0.1/hook', /本机|内网|保留/],
    ['http://[::1]/hook', /本机|内网|保留/],
    ['http://[fd00::1]/hook', /本机|内网|保留/],
    ['http://[fe80::1]/hook', /本机|内网|保留/],
    ['http://[::ffff:127.0.0.1]/hook', /本机|内网|保留/],
    ['https://user:pass@example.com/hook', /认证信息/],
  ];
  for (const [target, pattern] of blocked) {
    assert.throws(() => service.updatePolicy({ channels: policyChannels(target) }), pattern, target);
  }
  for (const target of ['https://example.com/hook', 'https://93.184.216.34/hook', 'http://[2606:4700:4700::1111]/hook']) {
    const saved = service.updatePolicy({ channels: policyChannels(target) });
    assert.equal(saved.channels.find((channel) => channel.id === 'hook')?.target, target);
  }
  const blockedAddresses = [
    '127.0.0.1', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.0.1', '169.254.1.1', '100.127.0.1',
    '0.0.0.0', '224.0.0.1', '255.255.255.255', '::', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1',
    '::ffff:7f00:1', '::ffff:127.0.0.1',
  ];
  for (const address of blockedAddresses) assert.equal(isBlockedAddress(address), true, address);
  for (const address of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '192.169.1.1', '2606:4700:4700::1111']) {
    assert.equal(isBlockedAddress(address), false, address);
  }
  assert.match(webhookTargetProblem('not a url', false) ?? '', /合法 URL/);
  assert.match(webhookTargetProblem('ftp://example.com/x', false) ?? '', /http/);
  const permissive = createNotifyService({ journal: createJournal(freshDir()), allowPrivateTargets: true });
  const saved = permissive.updatePolicy({ channels: policyChannels('http://127.0.0.1:9/hook') });
  assert.equal(saved.channels.find((channel) => channel.id === 'hook')?.target, 'http://127.0.0.1:9/hook');
});

test('F7-02 webhook delivery resolves DNS, blocks private results, forbids redirects and reports lookup failures', async () => {
  const journal = createJournal(freshDir());
  const fetched: Array<{ url: string; init: RequestInit | undefined }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    fetched.push({ url: String(input), init });
    return new Response(null, { status: 204 });
  };
  let lookupBehavior: () => Promise<readonly string[]> = async () => ['127.0.0.1'];
  const service = createNotifyService({ journal, fetch: fakeFetch, lookup: () => lookupBehavior() });
  service.updatePolicy({ channels: policyChannels('https://example.com/hook') });

  service.observe(warning('hook-private'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  assert.equal(fetched.length, 0, 'a webhook resolving to loopback is never called');
  let deliveries = service.deliveries().filter((item) => item.alertId === 'hook-private');
  assert.deepEqual(deliveries.map((item) => [item.channelId, item.outcome, item.detail]), [
    ['hook', 'failed', 'Webhook 目标解析到本机、内网或保留地址'],
  ]);

  lookupBehavior = async () => ['93.184.216.34'];
  service.observe(warning('hook-public'), { drill: false, at: '2026-12-17T09:01:00.000Z' });
  await service.flush();
  assert.equal(fetched.length, 1);
  assert.equal(fetched[0]?.url, 'https://example.com/hook');
  assert.equal(fetched[0]?.init?.method, 'POST');
  assert.equal(fetched[0]?.init?.redirect, 'error', 'webhook fetches never follow redirects');
  deliveries = service.deliveries().filter((item) => item.alertId === 'hook-public');
  assert.deepEqual(deliveries.map((item) => [item.channelId, item.outcome]), [['hook', 'delivered']]);

  lookupBehavior = async () => { throw new Error('dns down'); };
  service.observe(warning('hook-dns'), { drill: false, at: '2026-12-17T09:02:00.000Z' });
  await service.flush();
  assert.equal(fetched.length, 1, 'a DNS failure never calls the transport');
  deliveries = service.deliveries().filter((item) => item.alertId === 'hook-dns');
  assert.deepEqual(deliveries.map((item) => [item.channelId, item.outcome, item.detail]), [
    ['hook', 'failed', 'Webhook 地址解析失败'],
  ]);

  const wildcard = createNotifyService({ journal: createJournal(freshDir()), fetch: fakeFetch, lookup: async () => [] });
  wildcard.updatePolicy({ channels: policyChannels('https://example.com/hook') });
  wildcard.observe(warning('hook-empty-dns'), { drill: false, at: '2026-12-17T09:03:00.000Z' });
  await wildcard.flush();
  assert.equal(fetched.length, 1, 'an empty DNS answer never calls the transport');
  assert.equal(wildcard.deliveries().find((item) => item.alertId === 'hook-empty-dns')?.detail, 'Webhook 目标解析到本机、内网或保留地址');
  assert.equal(journal.verify('audit'), true);
});

test('F7-02 notification policy API rejects private webhook targets unless private targets are allowed', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const accounts: AccountConfig[] = [
    { id: 'owner', role: 'owner', token: 'owner-token' },
    { id: 'guest', role: 'guest', token: 'guest-token' },
  ];
  const body = { channels: policyChannels('http://127.0.0.1:9/hook') };
  const post = (url: string): Promise<Response> => fetch(`${url}/api/notifications/policy`, {
    method: 'POST',
    headers: { authorization: 'Bearer owner-token', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const strict = await createHub({ scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts, notifications: { tickMs: 0 } });
  try {
    const response = await post(strict.url);
    assert.equal(response.status, 400);
    const parsed = await response.json() as { error: string; message: string };
    assert.equal(parsed.error, 'bad_notify_policy');
    assert.match(parsed.message, /本机|内网|保留/);
  } finally {
    await strict.close();
  }
  const allowed = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts,
    notifications: { tickMs: 0, allowPrivateTargets: true },
  });
  try {
    const response = await post(allowed.url);
    assert.equal(response.status, 200);
    const parsed = await response.json() as { policy: { channels: Array<{ id: string; target?: string }> } };
    assert.equal(parsed.policy.channels.find((channel) => channel.id === 'hook')?.target, 'http://127.0.0.1:9/hook');
  } finally {
    await allowed.close();
  }
});
