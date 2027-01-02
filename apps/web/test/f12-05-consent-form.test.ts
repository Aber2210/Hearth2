// F12-05 同意面板纯辅助与响应 schema：技术列表解析、记录状态判定、登记表单校验、时间显示与响应解析。
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ConsentStatusResponseSchema, ConsentWriteResponseSchema, GrantConsentInputSchema,
} from '@hearth/protocol';
import type { ConsentRecord } from '@hearth/spec';
import {
  CONSENT_STATE_LABEL, buildGrantConsentInput, consentState, formatRecordTime, parseTechList,
} from '../src/lib/adminForm.ts';

const record = (patch: Partial<ConsentRecord> = {}): ConsentRecord => ({
  id: 'c-1',
  techIds: ['microwave-doppler', 'rssi'],
  grantedBy: '李女士',
  grantedAt: '2026-12-01T00:00:00.000Z',
  ...patch,
});

test('F12-05 consent state distinguishes active, revoked, expired and not-yet-granted records', () => {
  const at = '2026-12-17T00:00:00.000Z';
  assert.equal(consentState(record(), at), 'active');
  assert.equal(consentState(record({ expiresAt: '2027-01-01T00:00:00.000Z' }), at), 'active');
  assert.equal(consentState(record({ expiresAt: '2026-12-17T00:00:00.000Z' }), at), 'expired');
  assert.equal(consentState(record({ revokedAt: '2026-12-10T00:00:00.000Z', revokedBy: 'owner' }), at), 'revoked');
  assert.equal(consentState(record({ grantedAt: '2026-12-18T00:00:00.000Z' }), at), 'not_yet');
  assert.deepEqual(CONSENT_STATE_LABEL, { active: '有效', revoked: '已撤销', expired: '已过期', not_yet: '未生效' });
});

test('F12-05 technology list parsing trims, splits on common separators, dedupes and sorts', () => {
  assert.deepEqual(parseTechList(''), []);
  assert.deepEqual(parseTechList(' rssi, microwave-doppler '), ['microwave-doppler', 'rssi']);
  assert.deepEqual(parseTechList('rssi， microwave-doppler、rssi;  radar\nmmwave'), ['microwave-doppler', 'mmwave', 'radar', 'rssi']);
});

test('F12-05 grant form validates input and converts an optional expiry to ISO', () => {
  const now = '2026-12-17T00:00:00.000Z';
  const emptyTech = buildGrantConsentInput({ techIdsText: ' , ', grantedBy: '李女士' }, now);
  assert.equal(emptyTech.ok, false);
  assert.equal(!emptyTech.ok && emptyTech.error, '至少填写一种需要同意的传感器技术');

  const noGrantor = buildGrantConsentInput({ techIdsText: 'rssi', grantedBy: '  ' }, now);
  assert.equal(noGrantor.ok, false);
  assert.equal(!noGrantor.ok && noGrantor.error, '需要填写授予人');

  const badExpiry = buildGrantConsentInput({ techIdsText: 'rssi', grantedBy: '李女士', expiresAtText: 'soon' }, now);
  assert.equal(badExpiry.ok, false);
  assert.equal(!badExpiry.ok && badExpiry.error.includes('到期时间格式不正确'), true);

  const pastExpiry = buildGrantConsentInput({ techIdsText: 'rssi', grantedBy: '李女士', expiresAtText: '2026-06-01T00:00:00Z' }, now);
  assert.equal(pastExpiry.ok, false);
  assert.equal(!pastExpiry.ok && pastExpiry.error, '到期时间必须晚于当前时间');

  const plain = buildGrantConsentInput({ techIdsText: 'rssi, microwave-doppler', grantedBy: ' 李女士 ', note: '  已口头告知  ' }, now);
  assert.deepEqual(plain, {
    ok: true,
    input: { techIds: ['microwave-doppler', 'rssi'], grantedBy: '李女士', note: '已口头告知' },
  });

  const withExpiry = buildGrantConsentInput(
    { techIdsText: 'rssi', grantedBy: '李女士', expiresAtText: '2027-01-01T00:00:00Z', note: '   ' },
    now,
  );
  assert.deepEqual(withExpiry, {
    ok: true,
    input: { techIds: ['rssi'], grantedBy: '李女士', expiresAt: '2027-01-01T00:00:00.000Z' },
  });
});

test('F12-05 consent response schemas parse hub answers and reject malformed records', () => {
  const parsed = ConsentStatusResponseSchema.safeParse({
    at: '2026-12-17T00:00:00.000Z',
    records: [record(), record({ id: 'c-2', revokedAt: '2026-12-10T00:00:00.000Z', revokedBy: 'owner' })],
    required: ['microwave-doppler', 'rssi'],
    missing: ['microwave-doppler'],
  });
  assert.equal(parsed.success, true);
  assert.equal(ConsentStatusResponseSchema.safeParse({ at: '2026-12-17T00:00:00.000Z', records: [], required: [], missing: [] }).success, true);
  assert.equal(ConsentStatusResponseSchema.safeParse({
    at: '2026-12-17T00:00:00.000Z', records: [{ ...record(), techIds: [] }], required: [], missing: [],
  }).success, false, 'records keep every required consent field');

  assert.equal(ConsentWriteResponseSchema.safeParse({
    ok: true, consent: record(), at: '2026-12-17T00:00:00.000Z',
  }).success, true);
  assert.equal(ConsentWriteResponseSchema.safeParse({ ok: true, at: '2026-12-17T00:00:00.000Z' }).success, false);
  assert.equal(GrantConsentInputSchema.safeParse({ techIds: [], grantedBy: '李女士' }).success, false);
  assert.equal(GrantConsentInputSchema.safeParse({ techIds: ['rssi'], grantedBy: '李女士', expiresAt: 'not-a-time' }).success, false);
});

test('F12-05 record time formatting shows UTC minutes and keeps unparseable input as-is', () => {
  assert.equal(formatRecordTime('2026-12-17T04:41:18.727Z'), '2026-12-17 04:41');
  assert.equal(formatRecordTime('not-a-time'), 'not-a-time');
});
