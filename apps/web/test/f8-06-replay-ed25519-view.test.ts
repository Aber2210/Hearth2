// F8-06 Ed25519 anchor summary text (WU-140): describeReplayVerify renders Ed25519 counts and keeps HMAC text.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReplayVerifyResponse } from '@hearth/protocol';
import { describeReplayVerify } from '../src/lib/replay.ts';

const base: ReplayVerifyResponse = {
  at: '2026-12-17T00:00:00.000Z',
  ok: true,
  anchors: { count: 2, valid: true, head: 'a'.repeat(64), signed: 2, ed25519: true },
  runs: [{ runId: 'run-1', ok: true, frames: 2, hashed: 2, legacy: 0 }],
};

test('F8-06 replay verify view shows Ed25519 anchor signatures and keeps HMAC wording (WU-140)', () => {
  assert.equal(
    describeReplayVerify(base).text,
    '回放链校验通过：1 个回放，重写锚点 2 条（链有效，Ed25519 签名 2 条）。',
  );
  const hmac: ReplayVerifyResponse = { ...base, anchors: { count: 2, valid: true, signed: 2, hmac: true } };
  assert.equal(
    describeReplayVerify(hmac).text,
    '回放链校验通过：1 个回放，重写锚点 2 条（链有效，HMAC 签名 2 条）。',
  );
  const both: ReplayVerifyResponse = {
    ...base,
    anchors: { count: 2, valid: true, signed: 2, hmac: true, ed25519: true },
  };
  assert.equal(
    describeReplayVerify(both).text,
    '回放链校验通过：1 个回放，重写锚点 2 条（链有效，HMAC 签名 2 条，Ed25519 签名 2 条）。',
  );
});
