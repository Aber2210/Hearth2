// F7-02 / NFR-S Webhook 接收端有界重放缓存辅助：容量淘汰、TTL/时间戳过期清理、失败不消耗 nonce 与 clear。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebhookReplayGuard, signWebhookPayload } from '../src/webhookSign.ts';

const TS = 1_767_000_000;
const NOW = TS * 1000;
const BODY = '{"hello":"guard"}';
const request = (nonce: string, nowSeconds = TS) => {
  const timestamp = String(nowSeconds);
  return {
    secret: 's3cret', body: BODY, timestamp, nonce,
    signature: signWebhookPayload('s3cret', timestamp, nonce, BODY),
  };
};

test('F7-02 replay guard rejects replays, ignores failed signatures, and clear resets its cache', () => {
  const guard = createWebhookReplayGuard({ now: () => NOW });
  const nonce = '00112233445566778899aabbccddeeff';
  assert.deepEqual(guard.verify(request(nonce)), { ok: true });
  assert.equal(guard.size(), 1);
  assert.deepEqual(guard.verify(request(nonce)), { ok: false, reason: 'replayed_nonce' });
  assert.equal(guard.size(), 1);

  const badNonce = 'ffeeddccbbaa99887766554433221100';
  assert.deepEqual(guard.verify({ ...request(badNonce), secret: 'wrong' }), { ok: false, reason: 'bad_signature' });
  assert.equal(guard.size(), 1, 'failed verification must not consume the nonce');
  assert.deepEqual(guard.verify(request(badNonce)), { ok: true });

  guard.clear();
  assert.equal(guard.size(), 0);
  assert.deepEqual(guard.verify(request(nonce)), { ok: true }, 'after clear the nonce cache starts empty');
});

test('F7-02 replay guard bounds its cache by maxNonces and evicts the oldest accepted nonce first', () => {
  const guard = createWebhookReplayGuard({ now: () => NOW, maxNonces: 2 });
  const nonces = ['aa'.repeat(16), 'bb'.repeat(16), 'cc'.repeat(16)];
  assert.deepEqual(guard.verify(request(nonces[0] ?? '')), { ok: true });
  assert.deepEqual(guard.verify(request(nonces[1] ?? '')), { ok: true });
  assert.deepEqual(guard.verify(request(nonces[2] ?? '')), { ok: true });
  assert.equal(guard.size(), 2, 'cache never exceeds maxNonces');
  assert.deepEqual(guard.verify(request(nonces[2] ?? '')), { ok: false, reason: 'replayed_nonce' });
  assert.deepEqual(guard.verify(request(nonces[1] ?? '')), { ok: false, reason: 'replayed_nonce' });
  assert.deepEqual(guard.verify(request(nonces[0] ?? '')), { ok: true }, 'the evicted oldest nonce is no longer remembered');
  assert.equal(guard.size(), 2);
  assert.deepEqual(guard.verify(request(nonces[1] ?? '')), { ok: true }, 'insertion order eviction continues with the next oldest');

  const one = createWebhookReplayGuard({ now: () => NOW, maxNonces: 0 });
  assert.deepEqual(one.verify(request(nonces[0] ?? '')), { ok: true });
  assert.deepEqual(one.verify(request(nonces[1] ?? '')), { ok: true });
  assert.equal(one.size(), 1, 'maxNonces is clamped to at least 1');
});

test('F7-02 replay guard retains nonces until the signed timestamp is stale and prunes expired entries', () => {
  let now = NOW;
  const guard = createWebhookReplayGuard({ now: () => now, toleranceMs: 5000, nonceTtlMs: 1 });
  const nonce = 'dd'.repeat(16);
  assert.deepEqual(guard.verify(request(nonce)), { ok: true });
  now = NOW + 1500;
  assert.deepEqual(guard.verify(request(nonce)), { ok: false, reason: 'replayed_nonce' }, 'short nonceTtl still covers the timestamp tolerance');
  now = NOW + 5002;
  assert.deepEqual(guard.verify(request(nonce)), { ok: false, reason: 'stale_timestamp' });

  now = NOW + 20_000;
  const freshTs = Math.floor(now / 1000);
  const freshNonce = 'ee'.repeat(16);
  assert.deepEqual(guard.verify(request(freshNonce, freshTs)), { ok: true });
  assert.equal(guard.size(), 1, 'expired nonce was pruned before accepting the fresh request');
  assert.deepEqual(guard.verify(request(nonce, TS)), { ok: false, reason: 'stale_timestamp' });
});
