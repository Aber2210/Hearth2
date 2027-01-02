// F12-03 账号管理响应 schema 与角色标签：网关返回的账号列表/吊销响应可被浏览器解析，畸形响应被拒。
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AccountCreateInputSchema, AccountCreateResponseSchema, AccountRevokeResponseSchema, AccountsResponseSchema,
  AccountSummarySchema, AccountTokenResponseSchema, AccountTotpInputSchema, AccountTotpResponseSchema,
  AccountUpdateInputSchema, AccountUpdateResponseSchema,
} from '@hearth/protocol';
import { ROLE_LABEL, buildAccountCreateInput } from '../src/lib/adminForm.ts';

test('F12-03 account summaries and responses parse valid hub answers and reject malformed ones', () => {
  const active = { id: 'owner', name: '房主', role: 'owner', totpRequired: true, revoked: false };
  assert.equal(AccountSummarySchema.safeParse(active).success, true);
  assert.equal(AccountSummarySchema.safeParse({ id: 'guest', role: 'guest', totpRequired: false, revoked: false }).success, true);
  assert.equal(AccountSummarySchema.safeParse({ ...active, role: 'admin' }).success, false);
  assert.equal(AccountSummarySchema.safeParse({ ...active, totpRequired: 'yes' }).success, false);
  assert.equal(AccountSummarySchema.safeParse({ id: '', role: 'owner', totpRequired: false, revoked: false }).success, false);

  const list = AccountsResponseSchema.safeParse({
    accounts: [active, { id: 'care', role: 'caregiver', totpRequired: false, revoked: true, revokedAt: '2026-12-17T00:00:00.000Z', revokedBy: 'owner' }],
    at: '2026-12-17T00:00:01.000Z',
  });
  assert.equal(list.success, true);
  assert.equal(AccountsResponseSchema.safeParse({ accounts: [active] }).success, false);

  assert.equal(AccountRevokeResponseSchema.safeParse({
    ok: true, account: { ...active, revoked: true, revokedAt: '2026-12-17T00:00:02.000Z', revokedBy: 'owner' }, at: '2026-12-17T00:00:02.000Z',
  }).success, true);
  assert.equal(AccountRevokeResponseSchema.safeParse({ ok: true, at: '2026-12-17T00:00:02.000Z' }).success, true);
  assert.equal(AccountRevokeResponseSchema.safeParse({ ok: false, at: '2026-12-17T00:00:02.000Z' }).success, false);

  assert.deepEqual(ROLE_LABEL, { owner: '所有者', caregiver: '照护者', guest: '访客' });
});

test('F12-03 account admin forms and schemas validate creation, updates, TOTP actions and one-time answers', () => {
  const checked = buildAccountCreateInput({ id: ' nurse ', name: ' 护理员 ', role: 'caregiver', totpEnabled: true });
  assert.deepEqual(checked, {
    ok: true,
    input: { id: 'nurse', name: '护理员', role: 'caregiver', totpEnabled: true },
  });
  const noId = buildAccountCreateInput({ id: '  ', name: '', role: 'guest', totpEnabled: false });
  assert.equal(noId.ok, false);
  assert.equal(!noId.ok && noId.error, '需要填写账号 id');
  const longName = buildAccountCreateInput({ id: 'nurse', name: 'x'.repeat(65), role: 'guest', totpEnabled: false });
  assert.equal(longName.ok, false);
  assert.deepEqual(
    buildAccountCreateInput({ id: 'guest2', name: ' ', role: 'guest', totpEnabled: false }),
    { ok: true, input: { id: 'guest2', role: 'guest' } },
  );
  assert.equal(AccountCreateInputSchema.safeParse({ id: 'has space', role: 'guest' }).success, false);
  assert.equal(AccountCreateInputSchema.safeParse({ id: 'x', role: 'admin' }).success, false);
  assert.equal(AccountUpdateInputSchema.safeParse({ name: null, role: 'guest' }).success, true);
  assert.equal(AccountUpdateInputSchema.safeParse({ role: 'admin' }).success, false);
  assert.equal(AccountTotpInputSchema.safeParse({ action: 'rotate' }).success, true);
  assert.equal(AccountTotpInputSchema.safeParse({ action: 'delete' }).success, false);

  const account = { id: 'nurse', name: '护理员', role: 'caregiver', totpRequired: true, revoked: false };
  const at = '2026-12-17T00:00:00.000Z';
  assert.equal(AccountCreateResponseSchema.safeParse({
    ok: true, account, token: 'a'.repeat(43), totpSecret: 'JBSWY3DPEHPK3PXP', at,
  }).success, true);
  assert.equal(AccountCreateResponseSchema.safeParse({ ok: true, account, at }).success, false, 'new accounts must carry a token');
  assert.equal(AccountUpdateResponseSchema.safeParse({ ok: true, account, at }).success, true);
  assert.equal(AccountTokenResponseSchema.safeParse({ ok: true, account, token: 'b'.repeat(43), at }).success, true);
  assert.equal(AccountTotpResponseSchema.safeParse({ ok: true, account, totpSecret: 'SECRET', at }).success, true);
  assert.equal(AccountTotpResponseSchema.safeParse({ ok: true, account, at }).success, true, 'disable returns no secret');
});
