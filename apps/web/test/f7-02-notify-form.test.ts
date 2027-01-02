// F7-02/03 通知面板纯辅助：高级 JSON 草稿解析、渠道/免打扰不可变编辑、升级链摘要。
import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_NOTIFY_POLICY, NotifyPolicySchema } from '@hearth/protocol';
import {
  channelKindUnavailable, describeEscalation, pageWindow, parseHostList, parsePolicyJson, withChannel, withQuietHours,
  withWebhookAllowedHosts,
} from '../src/lib/notifyForm.ts';

test('F7-02 a channel kind is unavailable only when the gateway named its usable kinds and left this one out (WU-275)', () => {
  assert.equal(channelKindUnavailable(undefined, 'sms'), false, 'a gateway that reports nothing is trusted');
  assert.equal(channelKindUnavailable(['in_app', 'webhook'], 'webhook'), false);
  assert.equal(channelKindUnavailable(['in_app', 'webhook'], 'system_push'), true);
});

test('F7-02 notification form parses valid policy JSON and reports malformed or invalid drafts', () => {
  const parsed = parsePolicyJson(JSON.stringify(DEFAULT_NOTIFY_POLICY));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.ok ? parsed.policy : undefined, DEFAULT_NOTIFY_POLICY);

  const badJson = parsePolicyJson('{ not json');
  assert.equal(badJson.ok, false);
  assert.equal(!badJson.ok && badJson.error, '策略 JSON 格式不正确');

  const invalid = parsePolicyJson(JSON.stringify({
    ...DEFAULT_NOTIFY_POLICY,
    channels: [{ id: 'only', kind: 'in_app', enabled: true, minSeverity: 'info' }],
  }));
  assert.equal(invalid.ok, false);
  assert.match(!invalid.ok ? invalid.error : '', /至少需要两条/);

  const custom = parsePolicyJson(JSON.stringify({
    ...DEFAULT_NOTIFY_POLICY,
    quietHours: { enabled: true, start: '23:00', end: '06:30', utcOffsetMinutes: 480 },
  }));
  assert.equal(custom.ok, true);
  assert.equal(custom.ok && custom.policy.quietHours.utcOffsetMinutes, 480);
});

test('F7-02/03 notification form edits channels and quiet hours immutably and summarises escalation contacts', () => {
  const edited = withChannel(DEFAULT_NOTIFY_POLICY, 1, { enabled: false, minSeverity: 'critical' });
  assert.deepEqual(edited.channels.map((channel) => [channel.id, channel.enabled, channel.minSeverity]), [
    ['in-app', true, 'info'], ['system-push', false, 'critical'],
  ]);
  assert.deepEqual(DEFAULT_NOTIFY_POLICY.channels.map((channel) => [channel.id, channel.enabled, channel.minSeverity]), [
    ['in-app', true, 'info'], ['system-push', true, 'severe'],
  ], 'the original policy is not mutated');
  assert.equal(NotifyPolicySchema.safeParse(edited).success, false, 'disabling one channel breaks severe/critical coverage');

  const quiet = withQuietHours(DEFAULT_NOTIFY_POLICY, { enabled: true, start: '22:30' });
  assert.deepEqual(quiet.quietHours, { enabled: true, start: '22:30', end: '07:00', utcOffsetMinutes: 0 });
  assert.equal(DEFAULT_NOTIFY_POLICY.quietHours.enabled, false);

  assert.equal(describeEscalation(DEFAULT_NOTIFY_POLICY), '5 分钟 → 备用联系人；15 分钟 → 紧急联系人');
  assert.equal(describeEscalation({ ...DEFAULT_NOTIFY_POLICY, escalation: [] }), '未配置升级');
});
test('F7-02 notification form edits policy-level webhook hosts immutably and parses host lists', () => {
  assert.deepEqual(parseHostList(' hooks.example.com, *.notify.example.com，hooks.example.com\n'), [
    'hooks.example.com', '*.notify.example.com',
  ]);
  assert.deepEqual(parseHostList('  , '), []);
  const updated = withWebhookAllowedHosts(DEFAULT_NOTIFY_POLICY, ['hooks.example.com']);
  assert.deepEqual(updated.webhookAllowedHosts, ['hooks.example.com']);
  assert.deepEqual(DEFAULT_NOTIFY_POLICY.webhookAllowedHosts, [], 'the original policy is not mutated');
});
test('F7-02 notification panel page window clamps pages and returns slice bounds', () => {
  assert.deepEqual(pageWindow(0, 0, 10), { page: 0, pages: 1, start: 0, end: 0 });
  assert.deepEqual(pageWindow(25, 2, 10), { page: 2, pages: 3, start: 20, end: 25 });
  assert.deepEqual(pageWindow(25, 9, 10), { page: 2, pages: 3, start: 20, end: 25 });
  assert.deepEqual(pageWindow(25, -3, 10), { page: 0, pages: 3, start: 0, end: 10 });
  assert.deepEqual(pageWindow(5, Number.NaN, 0), { page: 0, pages: 5, start: 0, end: 1 });
  assert.deepEqual(pageWindow(Number.NaN, 1), { page: 0, pages: 1, start: 0, end: 0 });
  assert.deepEqual(pageWindow(7, 0), { page: 0, pages: 1, start: 0, end: 7 });
});
