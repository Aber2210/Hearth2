// F7-02/03/05 通知策略：默认 5/15 分钟升级链、严重及以上至少两条渠道、渠道/联系人/时段校验与辅助函数。
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  channelsForSeverity, contactForEscalation, DEFAULT_NOTIFY_POLICY, isQuietMinute, NotifyPolicySchema,
} from '@hearth/protocol';

test('F7-02/03 default policy maps channels by severity and escalates at 5 and 15 minutes', () => {
  assert.deepEqual(
    DEFAULT_NOTIFY_POLICY.channels.map((channel) => [channel.id, channel.kind, channel.enabled, channel.minSeverity]),
    [['in-app', 'in_app', true, 'info'], ['system-push', 'system_push', true, 'severe']],
  );
  assert.deepEqual(DEFAULT_NOTIFY_POLICY.contacts.map((contact) => contact.id), ['primary', 'backup', 'emergency']);
  assert.deepEqual(DEFAULT_NOTIFY_POLICY.escalation, [
    { afterMinutes: 5, contactId: 'backup' },
    { afterMinutes: 15, contactId: 'emergency' },
  ]);
  assert.deepEqual(DEFAULT_NOTIFY_POLICY.quietHours, { enabled: false, start: '22:00', end: '07:00', utcOffsetMinutes: 0 });

  assert.deepEqual(channelsForSeverity(DEFAULT_NOTIFY_POLICY, 'info').map((channel) => channel.id), ['in-app']);
  assert.deepEqual(channelsForSeverity(DEFAULT_NOTIFY_POLICY, 'warning').map((channel) => channel.id), ['in-app']);
  assert.deepEqual(channelsForSeverity(DEFAULT_NOTIFY_POLICY, 'severe').map((channel) => channel.id), ['in-app', 'system-push']);
  assert.deepEqual(channelsForSeverity(DEFAULT_NOTIFY_POLICY, 'critical').map((channel) => channel.id), ['in-app', 'system-push']);
  assert.equal(contactForEscalation(DEFAULT_NOTIFY_POLICY, 0)?.id, 'primary');
  assert.equal(contactForEscalation(DEFAULT_NOTIFY_POLICY, 1)?.id, 'backup');
  assert.equal(contactForEscalation(DEFAULT_NOTIFY_POLICY, 2)?.id, 'emergency');
  assert.equal(contactForEscalation(DEFAULT_NOTIFY_POLICY, 9)?.id, 'primary');
});

test('F7-05 quiet hours wrap midnight, honour the local offset, and validate their configuration', () => {
  const policy = NotifyPolicySchema.parse({
    quietHours: { enabled: true, start: '22:00', end: '07:00', utcOffsetMinutes: 0 },
  });
  assert.equal(isQuietMinute(policy, '2026-12-17T21:59:00.000Z'), false);
  assert.equal(isQuietMinute(policy, '2026-12-17T22:00:00.000Z'), true);
  assert.equal(isQuietMinute(policy, '2026-12-17T23:30:00.000Z'), true);
  assert.equal(isQuietMinute(policy, '2026-12-17T06:59:00.000Z'), true);
  assert.equal(isQuietMinute(policy, '2026-12-17T07:00:00.000Z'), false);

  const offset = NotifyPolicySchema.parse({
    quietHours: { enabled: true, start: '22:00', end: '07:00', utcOffsetMinutes: 480 },
  });
  assert.equal(isQuietMinute(offset, '2026-12-17T14:30:00.000Z'), true, '22:30 at UTC+8');
  assert.equal(isQuietMinute(offset, '2026-12-17T23:30:00.000Z'), false, '07:30 at UTC+8');
  assert.equal(isQuietMinute(DEFAULT_NOTIFY_POLICY, '2026-12-17T23:30:00.000Z'), false, 'disabled by default');
});

test('F7-02 policy rejects fewer than two channels for severe/critical and other invalid configurations', () => {
  const ok = (input: unknown): boolean => NotifyPolicySchema.safeParse(input).success;
  const withChannels = (channels: unknown[]) => ({ ...DEFAULT_NOTIFY_POLICY, channels });
  const two = [
    { id: 'in-app', kind: 'in_app', enabled: true, minSeverity: 'info' },
    { id: 'system-push', kind: 'system_push', enabled: true, minSeverity: 'severe' },
  ];
  assert.equal(ok(withChannels([two[0]])), false, 'severe/critical need at least two enabled channels');
  assert.equal(ok(withChannels([two[0], { ...two[1], enabled: false }])), false, 'disabled channels do not count');
  assert.equal(ok(withChannels([two[0], { ...two[1], minSeverity: 'critical' }])), false, 'severe still needs two');
  assert.equal(ok(withChannels([two[0], { id: 'hook', kind: 'webhook', enabled: true, minSeverity: 'severe', target: 'https://example.test/hook' }])), true);
  assert.equal(ok(withChannels([two[0], { id: 'hook', kind: 'webhook', enabled: true, minSeverity: 'severe' }])), false, 'webhook needs a URL');
  assert.equal(ok(withChannels([two[0], { id: 'hook', kind: 'webhook', enabled: true, minSeverity: 'severe', target: 'ftp://example.test/hook' }])), false);
  assert.equal(ok(withChannels([two[0], { id: 'sms1', kind: 'sms', enabled: true, minSeverity: 'severe' }])), false, 'sms needs a target');
  assert.equal(ok(withChannels([two[0], { id: 'sms1', kind: 'sms', enabled: true, minSeverity: 'severe', target: '+8613800000000' }])), true);
  assert.equal(ok(withChannels([two[0], two[1], { ...two[0], minSeverity: 'info' }])), false, 'channel ids must be unique');

  assert.equal(ok({ ...DEFAULT_NOTIFY_POLICY, contacts: [{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }] }), false);
  assert.equal(ok({ ...DEFAULT_NOTIFY_POLICY, escalation: [{ afterMinutes: 15, contactId: 'backup' }, { afterMinutes: 5, contactId: 'emergency' }] }), false);
  assert.equal(ok({ ...DEFAULT_NOTIFY_POLICY, escalation: [{ afterMinutes: 5, contactId: 'ghost' }] }), false);
  assert.equal(ok({ ...DEFAULT_NOTIFY_POLICY, quietHours: { enabled: true, start: '22:00', end: '22:00' } }), false);
  assert.equal(ok({ ...DEFAULT_NOTIFY_POLICY, quietHours: { enabled: true, start: '25:00', end: '07:00' } }), false);
  assert.equal(ok({ ...DEFAULT_NOTIFY_POLICY, channels: [] }), false);
});
test('F7-02 policy carries a validated policy-level webhook host allowlist (default empty)', () => {
  assert.deepEqual(DEFAULT_NOTIFY_POLICY.webhookAllowedHosts, []);
  const ok = (hosts: unknown): boolean => NotifyPolicySchema.safeParse({
    ...DEFAULT_NOTIFY_POLICY, webhookAllowedHosts: hosts,
  }).success;
  assert.equal(ok([]), true);
  assert.equal(ok(['hooks.example.com']), true);
  assert.equal(ok(['*.notify.example.com', '192.0.2.10']), true);
  for (const bad of [
    ['https://hooks.example.com'], ['hooks.example.com/path'], ['hooks.example.com:443'], ['*.example.com.'],
    ['*.*.example.com'], ['exa mple.com'], [''], ['localhost'], ['hooks.example.com', 'HOOKS.example.com'],
    ['a'.repeat(260)],
  ]) {
    assert.equal(ok(bad), false, JSON.stringify(bad));
  }
  assert.equal(ok(Array.from({ length: 51 }, (_, index) => `h${index}.example.com`)), false, 'at most 50 entries');
});
