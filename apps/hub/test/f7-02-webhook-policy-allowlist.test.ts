// F7-02 / NFR-S 策略级 Webhook 主机白名单：协议字段、策略更新校验/部分合并、投递/恢复交集校验与网关 API。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NotifyPolicySchema, type AlertRecord } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-policy-hosts-'));
const policyChannels = (target: string) => [
  { id: 'in-app', kind: 'in_app' as const, enabled: true, minSeverity: 'severe' as const },
  { id: 'hook', kind: 'webhook' as const, enabled: true, minSeverity: 'warning' as const, target },
];
const warning = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'warning', status: 'open', recurrences: 0, raisedAt: 1,
  message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const publicLookup = async (): Promise<string[]> => ['93.184.216.34'];

test('F7-02 policy-level webhook allowlist gates updates, validates patterns and survives partial merges', () => {
  const service = createNotifyService({ journal: createJournal(freshDir()) });
  assert.throws(
    () => service.updatePolicy({
      channels: policyChannels('https://evil.example.com/hook'), webhookAllowedHosts: ['hooks.example.com'],
    }),
    /策略允许的域名列表/,
  );
  const saved = service.updatePolicy({
    channels: policyChannels('https://hooks.example.com/hook'),
    webhookAllowedHosts: ['hooks.example.com', '*.notify.example.com'],
  });
  assert.deepEqual(saved.webhookAllowedHosts, ['hooks.example.com', '*.notify.example.com']);
  assert.equal(saved.channels.find((channel) => channel.id === 'hook')?.target, 'https://hooks.example.com/hook');

  const kept = service.updatePolicy({ quietHours: { enabled: true } });
  assert.deepEqual(kept.webhookAllowedHosts, ['hooks.example.com', '*.notify.example.com']);

  for (const target of ['https://notify.example.com/hook', 'https://sub.notify.example.com/hook']) {
    const next = service.updatePolicy({ channels: policyChannels(target) });
    assert.equal(next.channels.find((channel) => channel.id === 'hook')?.target, target);
  }
  assert.throws(
    () => service.updatePolicy({ webhookAllowedHosts: ['https://hooks.example.com'] }),
    /Webhook 允许主机格式不合法/,
  );
  assert.throws(
    () => service.updatePolicy({ webhookAllowedHosts: ['hooks.example.com', 'HOOKS.example.com'] }),
    /Webhook 允许主机重复/,
  );
});

test('F7-02 policy-level allowlist is enforced at delivery and retry recovery alongside the process list', async () => {
  const fetched: string[] = [];
  const fakeFetch: typeof fetch = async (input) => {
    fetched.push(String(input));
    return new Response(null, { status: 204 });
  };
  const blockedJournal = createJournal(freshDir());
  blockedJournal.audit('notify.policy_updated', {
    policy: NotifyPolicySchema.parse({
      channels: policyChannels('https://other.example.com/hook'), webhookAllowedHosts: ['hooks.example.com'],
    }),
  });
  const blocked = createNotifyService({ journal: blockedJournal, fetch: fakeFetch, lookup: publicLookup });
  blocked.observe(warning('policy-blocked'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await blocked.flush();
  assert.equal(fetched.length, 0);
  assert.equal(
    blocked.deliveries().find((item) => item.alertId === 'policy-blocked')?.detail,
    'webhook 目标不在策略允许的域名列表中',
  );

  const okJournal = createJournal(freshDir());
  okJournal.audit('notify.policy_updated', {
    policy: NotifyPolicySchema.parse({
      channels: policyChannels('https://hooks.example.com/hook'), webhookAllowedHosts: ['hooks.example.com'],
    }),
  });
  const allowed = createNotifyService({ journal: okJournal, fetch: fakeFetch, lookup: publicLookup });
  allowed.observe(warning('policy-allowed'), { drill: false, at: '2026-12-17T09:00:01.000Z' });
  await allowed.flush();
  assert.deepEqual(fetched, ['https://hooks.example.com/hook']);
  assert.equal(allowed.deliveries().find((item) => item.alertId === 'policy-allowed')?.outcome, 'delivered');

  const intersectJournal = createJournal(freshDir());
  intersectJournal.audit('notify.policy_updated', {
    policy: NotifyPolicySchema.parse({
      channels: policyChannels('https://hooks.example.com/hook'), webhookAllowedHosts: ['other.example.com'],
    }),
  });
  const intersect = createNotifyService({
    journal: intersectJournal, fetch: fakeFetch, lookup: publicLookup, webhookAllowedHosts: ['hooks.example.com'],
  });
  intersect.observe(warning('policy-intersect'), { drill: false, at: '2026-12-17T09:00:02.000Z' });
  await intersect.flush();
  assert.equal(fetched.length, 1, 'both process and policy lists must allow the host');
  assert.equal(
    intersect.deliveries().find((item) => item.alertId === 'policy-intersect')?.detail,
    'webhook 目标不在策略允许的域名列表中',
  );

  const dir = freshDir();
  const queueFile = join(dir, 'notify-retry-queue.json');
  const journal = createJournal(dir);
  journal.audit('notify.policy_updated', {
    policy: NotifyPolicySchema.parse({
      channels: policyChannels('https://allowed.example.com/hook'), webhookAllowedHosts: ['allowed.example.com'],
    }),
  });
  const failingFetch: typeof fetch = async () => new Response(null, { status: 503 });
  const first = createNotifyService({
    journal, fetch: failingFetch, lookup: publicLookup, webhookRetries: 1, webhookRetryDelayMs: 100,
    retryQueueFile: queueFile, sleep: async () => { throw new Error('simulated restart'); },
  });
  first.observe(warning('policy-recovery'), { drill: false, at: '2026-12-17T09:00:03.000Z' });
  await first.flush();
  assert.equal((JSON.parse(readFileSync(queueFile, 'utf8')) as unknown[]).length, 1);
  journal.audit('notify.policy_updated', {
    policy: NotifyPolicySchema.parse({
      channels: policyChannels('https://allowed.example.com/hook'), webhookAllowedHosts: ['other.example.com'],
    }),
  });
  let recoveryCalls = 0;
  const recoveryFetch: typeof fetch = async () => {
    recoveryCalls += 1;
    return new Response(null, { status: 204 });
  };
  const second = createNotifyService({
    journal, fetch: recoveryFetch, lookup: publicLookup, webhookRetries: 1, webhookRetryDelayMs: 100,
    retryQueueFile: queueFile, sleep: async () => undefined,
  });
  await second.flush();
  assert.equal(recoveryCalls, 0, 'recovery re-checks against the current policy allowlist');
  const latest = second.deliveries().filter((item) => item.alertId === 'policy-recovery').at(-1);
  assert.equal(latest?.detail, 'webhook 目标不在策略允许的域名列表中');
  assert.deepEqual(JSON.parse(readFileSync(queueFile, 'utf8')), []);
});

test('F7-02 hub exposes the policy-level webhook allowlist through the notifications API', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const accounts: AccountConfig[] = [{ id: 'owner', role: 'owner', token: 'owner-token' }];
  const hub = await createHub({ scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts });
  const postPolicy = (body: Record<string, unknown>): Promise<Response> => fetch(`${hub.url}/api/notifications/policy`, {
    method: 'POST',
    headers: { authorization: 'Bearer owner-token', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  try {
    const rejected = await postPolicy({
      channels: policyChannels('https://evil.example.com/hook'), webhookAllowedHosts: ['hooks.example.com'],
    });
    assert.equal(rejected.status, 400);
    const error = await rejected.json() as { error: string; message: string };
    assert.equal(error.error, 'bad_notify_policy');
    assert.match(error.message, /策略允许的域名列表/);

    const accepted = await postPolicy({
      channels: policyChannels('https://hooks.example.com/hook'),
      webhookAllowedHosts: ['hooks.example.com', '*.notify.example.com'],
    });
    assert.equal(accepted.status, 200);
    const saved = await accepted.json() as { policy: { webhookAllowedHosts: string[] } };
    assert.deepEqual(saved.policy.webhookAllowedHosts, ['hooks.example.com', '*.notify.example.com']);

    const partial = await postPolicy({ quietHours: { enabled: true } });
    assert.equal(partial.status, 200);
    const state = await fetch(`${hub.url}/api/notifications`, { headers: { authorization: 'Bearer owner-token' } });
    const body = await state.json() as { policy: { quietHours: { enabled: boolean }; webhookAllowedHosts: string[] } };
    assert.equal(body.policy.quietHours.enabled, true);
    assert.deepEqual(body.policy.webhookAllowedHosts, ['hooks.example.com', '*.notify.example.com']);
  } finally {
    await hub.close();
  }
});
