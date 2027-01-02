// F12-05 / F12-07 / F16-09 privacy policy: consent for intrusive/covert sensors and retention expiry rules.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ConsentRecord, DEFAULT_RETENTION, RetentionPolicy, isConsentActive, missingConsents,
  partitionExpired, requiresConsent, retentionCutoffIso, retentionExpired, sensitiveTechIds,
} from '@hearth/spec';

const profiles = [
  { id: 'mmwave-fmcw', intrusion: 3, covertness: 3 },
  { id: 'rgb-camera', intrusion: 5, covertness: 1 },
  { id: 'microwave-doppler', intrusion: 1, covertness: 5 },
  { id: 'pressure-floor', intrusion: 1, covertness: 3 },
];
const NOW = '2026-12-17T00:00:00.000Z';
const DAY = 86_400_000;

test('F12-05 consent is required for intrusion >=4 or covertness >=4; unknown tech fails closed', () => {
  assert.equal(requiresConsent(profiles[0]!), false);
  assert.equal(requiresConsent(profiles[1]!), true);
  assert.equal(requiresConsent(profiles[2]!), true);
  assert.equal(requiresConsent(profiles[3]!), false);
  assert.deepEqual(sensitiveTechIds([{ techId: 'mmwave-fmcw' }, { techId: 'rssi' }, { techId: 'rgb-camera' }, { techId: 'rgb-camera' }], profiles), ['rgb-camera', 'rssi']);
  assert.deepEqual(sensitiveTechIds([{ techId: 'pressure-floor' }], profiles), []);
});

test('F12-05 active consent covers granted tech ids until revoked or expired', () => {
  const base = ConsentRecord.parse({
    id: 'c-1', techIds: ['rssi', 'microwave-doppler'], grantedBy: '住户甲',
    grantedAt: NOW, expiresAt: new Date(Date.parse(NOW) + DAY).toISOString(),
  });
  assert.equal(isConsentActive(base, NOW), true);
  assert.equal(isConsentActive(base, new Date(Date.parse(NOW) + DAY - 1).toISOString()), true);
  assert.equal(isConsentActive(base, new Date(Date.parse(NOW) + DAY).toISOString()), false, 'expiry instant is excluded');
  assert.equal(isConsentActive({ ...base, revokedAt: NOW, revokedBy: '住户乙' }, NOW), false);
  assert.equal(isConsentActive({ ...base, revokedAt: new Date(Date.parse(NOW) + DAY).toISOString() }, NOW), true);
  assert.equal(isConsentActive({ ...base, grantedAt: new Date(Date.parse(NOW) + 1).toISOString() }, NOW), false);

  const placements = [{ techId: 'rssi' }, { techId: 'microwave-doppler' }, { techId: 'pressure-floor' }];
  assert.deepEqual(missingConsents(placements, profiles, [], NOW), ['microwave-doppler', 'rssi']);
  assert.deepEqual(missingConsents(placements, profiles, [base], NOW), []);
  assert.deepEqual(missingConsents(placements, profiles, [base], new Date(Date.parse(NOW) + DAY).toISOString()), ['microwave-doppler', 'rssi']);
  const onlyRssi = { ...base, id: 'c-2', techIds: ['rssi'] };
  assert.deepEqual(missingConsents(placements, profiles, [onlyRssi], NOW), ['microwave-doppler']);
});

test('F12-07 retention policy has 90-day event default and deterministic expiry helpers', () => {
  assert.deepEqual(DEFAULT_RETENTION, { eventDays: 90, auditDays: 365, tempPhotoMinutes: 0 });
  assert.deepEqual(RetentionPolicy.parse({}), DEFAULT_RETENTION);
  assert.equal(retentionCutoffIso(NOW, 90), new Date(Date.parse(NOW) - 90 * DAY).toISOString());
  assert.equal(retentionExpired(new Date(Date.parse(NOW) - 91 * DAY).toISOString(), NOW, 90), true);
  assert.equal(retentionExpired(new Date(Date.parse(NOW) - 90 * DAY).toISOString(), NOW, 90), false, 'cutoff itself is kept');
  assert.equal(retentionExpired(NOW, NOW, 90), false);
  const items = [
    { id: 'old', at: new Date(Date.parse(NOW) - 100 * DAY).toISOString() },
    { id: 'edge', at: new Date(Date.parse(NOW) - 90 * DAY).toISOString() },
    { id: 'new', at: NOW },
  ];
  const split = partitionExpired(items, (item) => item.at, NOW, 90);
  assert.deepEqual(split.expired.map((item) => item.id), ['old']);
  assert.deepEqual(split.keep.map((item) => item.id), ['edge', 'new']);
  assert.throws(() => retentionCutoffIso(NOW, -1), /0–3650/);
  assert.throws(() => retentionExpired('not-a-date', NOW, 90), /ISO/);
  const valid = RetentionPolicy.safeParse({ eventDays: 30, auditDays: 180, tempPhotoMinutes: 15 });
  assert.equal(valid.success, true);
  assert.equal(RetentionPolicy.safeParse({ eventDays: 0 }).success, false);
  assert.equal(RetentionPolicy.safeParse({ tempPhotoMinutes: -1 }).success, false);
});
