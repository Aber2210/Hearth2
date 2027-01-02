// F12-03 账号（WU-279，审计补充）：经办人的账号 id 按账号表显示成名字；取不到名字（照护者列不出账号表）时显示 id。
import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountSummarySchema } from '@hearth/protocol';
import { accountLabel, mergeAccountNames } from '../src/lib/accounts.ts';

const account = (id: string, name?: string) => AccountSummarySchema.parse({
  id, role: 'owner', totpRequired: false, revoked: false, ...(name === undefined ? {} : { name }),
});

test('F12-03 operator ids resolve to account names once the names are known, and to the id otherwise', () => {
  const names: Record<string, string> = {};
  assert.equal(accountLabel(names, 'owner'), 'owner', '还没有账号表：显示 id');
  assert.equal(mergeAccountNames(names, [account('owner', '房主'), account('caregiver'), account('guest', '访客')]), true);
  assert.deepEqual(names, { owner: '房主', guest: '访客' });
  assert.equal(accountLabel(names, 'owner'), '房主');
  assert.equal(accountLabel(names, 'caregiver'), 'caregiver', '没有名字的账号仍显示 id');
  assert.equal(accountLabel(names, 'daughter'), 'daughter', '不在账号表里的 id 原样显示');
  assert.equal(accountLabel(names, undefined), undefined);

  // Renaming an account changes the table; merging the same list again changes nothing.
  assert.equal(mergeAccountNames(names, [account('owner', '房主'), account('guest', '访客')]), false);
  assert.equal(mergeAccountNames(names, [account('guest', '老访客')]), true);
  assert.equal(accountLabel(names, 'guest'), '老访客');
});
